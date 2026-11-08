#!/usr/bin/env python3
"""汉字帆船 - 生成「自然好听」的朗读音频（可选，但强烈推荐）

用微软 Edge 的神经网络语音（和手机语音助手同级别的音质）把每个字的
「字 + 词1 + 词2」一口气读成一整句，比浏览器自带的系统语音自然得多：
语调连贯、有停顿和轻重，不像机器一个字一个字往外蹦。

用法：
    pip install edge-tts
    python3 generate_audio.py                       # 默认 XiaoxiaoNeural（温柔女声）
    python3 generate_audio.py zh-CN-YunxiNeural     # 换成年轻男声
    python3 generate_audio.py zh-CN-XiaoyiNeural    # 换成活泼女声

常用中文声音（直接在上面换即可）：
    zh-CN-XiaoxiaoNeural   温柔女声（默认，适合教小朋友）
    zh-CN-XiaoyiNeural     活泼女声
    zh-CN-XiaomengNeural   温柔女声（更成熟）
    zh-CN-YunxiNeural      年轻男声
    zh-CN-YunjianNeural    男声（浑厚）

生成完刷新页面即可生效；游戏会自动优先播放这些音频，没有则回退到浏览器语音。
"""
import asyncio
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "audio")

VOICE = sys.argv[1] if len(sys.argv) > 1 else "zh-CN-XiaoxiaoNeural"
RATE = "-12%"      # 比正常慢一点，儿童更容易听清
PITCH = "+4Hz"     # 音调略高一点，更亲切

ENTRY = re.compile(
    r'\{\s*c:\s*"(.+?)",\s*p:\s*"(.+?)",\s*w:\s*\[\s*"(.+?)",\s*"(.+?)"\s*\]\s*\}'
)


def load_hanzi():
    with open(os.path.join(HERE, "data.js"), encoding="utf-8") as f:
        text = f.read()
    items = ENTRY.findall(text)
    if not items:
        print("没能从 data.js 里解析出汉字，请检查文件格式。")
        sys.exit(1)
    return items


async def synth(text, path):
    """合成一句，返回 WordBoundary 事件列表"""
    import edge_tts
    comm = edge_tts.Communicate(text, VOICE, rate=RATE, pitch=PITCH,
                                boundary="WordBoundary")
    audio = b""
    bounds = []
    async for ch in comm.stream():
        if ch["type"] == "audio":
            audio += ch["data"]
        elif ch["type"] == "WordBoundary":
            bounds.append((ch["offset"], ch["text"]))
    with open(path, "wb") as f:
        f.write(audio)
    return bounds


def timeline_of(bounds, parts):
    """从 WordBoundary 事件里找出每一段的起始时间（秒）

    注意：中文分词可能把「一只」拆成「一」「只」两个事件，所以这里按
    「字符流位置」来匹配，而不是按词匹配 —— 只要某一段的第一个字出现在
    字符流的哪个位置，那个事件的时间就是这一段的开始。
    """
    flat = "".join(parts)          # 例：只 + 只有 + 一只 -> "只只有一只"
    starts, pos = [], 0
    for p in parts:
        starts.append(pos)
        pos += len(p)

    tl, ni, cursor = [], 0, 0
    for offset, txt in bounds:
        t = txt.strip("，。、！？；： ")
        if not t:
            continue
        while ni < len(starts) and cursor <= starts[ni] < cursor + len(t):
            tl.append(round(offset / 1e7, 3))
            ni += 1
        cursor += len(t)
    return tl if ni == len(parts) else None


async def main():
    try:
        import edge_tts  # noqa: F401
    except ImportError:
        print("缺少 edge-tts，请先安装：  pip install edge-tts")
        sys.exit(1)

    items = load_hanzi()
    os.makedirs(OUT, exist_ok=True)
    manifest_path = os.path.join(OUT, "manifest.json")
    manifest = {}
    if os.path.exists(manifest_path):
        try:
            with open(manifest_path, encoding="utf-8") as f:
                manifest = json.load(f)
        except Exception:
            manifest = {}

    print("声音：%s   语速：%s   音调：%s" % (VOICE, RATE, PITCH))
    print("共 %d 个汉字，开始生成…" % len(items))

    for i, (char, pinyin, w1, w2) in enumerate(items):
        parts = [char, w1, w2]
        sentence = "，".join(parts)
        name = "%03d.mp3" % i
        path = os.path.join(OUT, name)

        # 已经有了就跳过（方便中断后续跑；要整体重来就把 audio/ 目录删掉）
        if isinstance(manifest.get(sentence), dict) and os.path.exists(path):
            print("[%3d/%d] %s 已有整句音频，跳过" % (i + 1, len(items), char))
            continue

        bounds = await synth(sentence, path)
        tl = timeline_of(bounds, parts)
        if tl:
            manifest[sentence] = {"file": "audio/" + name, "timeline": tl}
            print("[%3d/%d] %s(%s) %s -> %s" % (i + 1, len(items), char, pinyin, sentence, tl))
        else:
            # 时间轴没抽出来 -> 退化为分段音频，保证字幕高亮仍然准确
            for j, p in enumerate(parts):
                pname = "%03d_%d.mp3" % (i, j)
                await synth(p, os.path.join(OUT, pname))
                manifest[p] = "audio/" + pname
            print("[%3d/%d] %s(%s) * 分段" % (i + 1, len(items), char, pinyin))

        # 每 10 个字存一次，中途断了也不丢进度
        if (i + 1) % 10 == 0:
            with open(manifest_path, "w", encoding="utf-8") as f:
                json.dump(manifest, f, ensure_ascii=False, indent=1)

    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)

    # 清掉不再被引用到的旧文件
    used = set()
    for v in manifest.values():
        if isinstance(v, dict):
            used.add(os.path.basename(v["file"]))
        else:
            used.add(os.path.basename(v))
    for n in os.listdir(OUT):
        if n.endswith(".mp3") and n not in used:
            os.remove(os.path.join(OUT, n))

    size = sum(os.path.getsize(os.path.join(OUT, n)) for n in os.listdir(OUT)
               if n.endswith(".mp3"))
    print("\n完成：%d 个汉字，音频共 %.1f MB -> %s" % (len(items), size / 1048576, OUT))
    print("刷新浏览器即可听到新的声音。")


if __name__ == "__main__":
    asyncio.run(main())

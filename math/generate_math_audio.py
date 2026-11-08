#!/usr/bin/env python3
"""数学方块 - 生成「自然好听」的朗读音频（可选，但强烈推荐）

把十以内加减法四种题型会用到的所有句子，用微软 Edge 神经网络语音
（和手机语音助手同级别的音质）预先合成成 mp3：

    加法题面   「2加几等于6」          加法解答   「2加4等于6」
    减法题面   「6减2等于几」          减法解答   「6减2等于4」
    拆分题面   「6可以拆成2和几」      拆分解答   「6拆分成2和4」
    合成题面   「2和4合成几」          合成解答   「2和4合成6」
    界面语音   「答对啦」「真棒」「再想一想」「我们来算数吧」

共 499 句，约 7 MB。游戏运行时只会出现这些句子，所以全部预生成后，
任何设备上音质都稳定，不依赖浏览器/系统的语音包。

用法：
    pip install edge-tts
    python3 generate_math_audio.py                       # 默认 XiaoxiaoNeural（温柔女声）
    python3 generate_math_audio.py zh-CN-YunxiNeural     # 换成年轻男声

中断了直接重跑即可，已生成的会自动跳过；想整体重来就删掉 audio/ 目录。
"""
import asyncio
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "audio")

VOICE = sys.argv[1] if len(sys.argv) > 1 else "zh-CN-XiaoxiaoNeural"
RATE = "-12%"      # 比正常慢一点，儿童更容易听清
PITCH = "+4Hz"     # 音调略高一点，更亲切
CONCURRENCY = 6    # 并发数，太高容易被限流


def all_phrases():
    """枚举游戏里可能出现的所有句子。

    !!! 这里的枚举逻辑必须和 math.js 里的 genProblem() 完全一致 !!!
    新增题型或改了说法，两边要同步改，否则那句会回退到浏览器语音。
    """
    qs, ans = [], []

    # 加法：a + □ = c（空格永远在第二个加数）
    for a in range(1, 10):
        for b in range(1, 11 - a):
            c = a + b
            qs.append("%d加几等于%d" % (a, c))
            ans.append("%d加%d等于%d" % (a, b, c))

    # 减法：c - a = □（空格永远在得数）
    for c in range(2, 11):
        for a in range(1, c):
            qs.append("%d减%d等于几" % (c, a))
            ans.append("%d减%d等于%d" % (c, a, c - a))

    # 拆分：n 拆成 x 和 y（x / y 都可能被挖空）
    for n in range(2, 11):
        for x in range(1, n):
            y = n - x
            qs.append("%d可以拆成%d和几" % (n, x))
            qs.append("%d可以拆成几和%d" % (n, y))
            ans.append("%d拆分成%d和%d" % (n, x, y))

    # 合成：x 和 y 合成 n（得数 / x / y 都可能被挖空）
    for x in range(1, 10):
        for y in range(1, 11 - x):
            n = x + y
            qs.append("%d和%d合成几" % (x, y))
            qs.append("几和%d合成%d" % (y, n))
            qs.append("%d和几合成%d" % (x, n))
            ans.append("%d和%d合成%d" % (x, y, n))

    ui = ["答对啦", "真棒", "再想一想", "我们来算数吧"]

    # 按出现顺序去重（不同题型之间理论上不会重复，保险起见）
    seen, uniq = set(), []
    for s in qs + ans + ui:
        if s not in seen:
            seen.add(s)
            uniq.append(s)
    # 排序后编号，保证文件名和句子的对应关系跨次运行稳定
    return sorted(uniq)


async def synth(text, path):
    import edge_tts
    comm = edge_tts.Communicate(text, VOICE, rate=RATE, pitch=PITCH)
    audio = b""
    async for ch in comm.stream():
        if ch["type"] == "audio":
            audio += ch["data"]
    if not audio:
        raise RuntimeError("empty audio")
    with open(path, "wb") as f:
        f.write(audio)


async def worker(jobs, sem, prog):
    while jobs:
        text, name = jobs.pop()
        path = os.path.join(OUT, name)
        async with sem:
            for attempt in range(4):
                try:
                    await synth(text, path)
                    prog["done"] += 1
                    if prog["done"] % 25 == 0 or not jobs:
                        print("  进度 %d/%d（最新：%s）"
                              % (prog["done"], prog["total"], text))
                        with open(prog["manifest_path"], "w", encoding="utf-8") as f:
                            json.dump(prog["manifest"], f, ensure_ascii=False, indent=1)
                    break
                except Exception as e:
                    if attempt == 3:
                        prog["fail"].append(text)
                        print("  ✗ 失败（已重试 3 次）：%s  %s" % (text, e))
                    else:
                        await asyncio.sleep(1.5 * (attempt + 1))


async def main():
    try:
        import edge_tts  # noqa: F401
    except ImportError:
        print("缺少 edge-tts，请先安装：  pip install edge-tts")
        sys.exit(1)

    phrases = all_phrases()
    os.makedirs(OUT, exist_ok=True)
    manifest_path = os.path.join(OUT, "manifest.json")
    manifest = {}
    if os.path.exists(manifest_path):
        try:
            with open(manifest_path, encoding="utf-8") as f:
                manifest = json.load(f)
        except Exception:
            manifest = {}

    # 文件名 = 在全量列表里的序号，稳定且可续跑
    jobs = []
    for i, text in enumerate(phrases):
        name = "%03d.mp3" % i
        entry = manifest.get(text)
        if isinstance(entry, dict) and entry.get("file") == "audio/" + name \
                and os.path.exists(os.path.join(OUT, name)):
            continue
        jobs.append((text, name))
        manifest[text] = {"file": "audio/" + name}

    print("声音：%s   语速：%s   音调：%s" % (VOICE, RATE, PITCH))
    print("共 %d 句，其中 %d 句需要生成…" % (len(phrases), len(jobs)))

    sem = asyncio.Semaphore(CONCURRENCY)
    prog = {"done": 0, "total": len(jobs), "fail": [],
            "manifest": manifest, "manifest_path": manifest_path}

    # 多个 worker 从同一个队列里抢活
    nworker = min(CONCURRENCY, max(1, len(jobs)))
    await asyncio.gather(*[worker(jobs, sem, prog) for _ in range(nworker)])

    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)

    # 清掉不再被引用的旧文件
    used = {os.path.basename(v["file"]) for v in manifest.values()}
    for n in os.listdir(OUT):
        if n.endswith(".mp3") and n not in used:
            os.remove(os.path.join(OUT, n))

    size = sum(os.path.getsize(os.path.join(OUT, n)) for n in os.listdir(OUT)
               if n.endswith(".mp3"))
    print("\n完成：%d 句（失败 %d 句），音频共 %.1f MB -> %s"
          % (len(manifest), len(prog["fail"]), size / 1048576, OUT))
    if prog["fail"]:
        print("失败的句子（重跑一次即可补齐）：")
        for t in prog["fail"]:
            print("   ", t)
    else:
        print("刷新浏览器即可听到新的声音。")


if __name__ == "__main__":
    asyncio.run(main())

# 🎮 学习小游戏 · 识字与算数

给 4–8 岁孩子的两个学习小游戏，共用一个本地服务：

| 游戏 | 地址 | 玩法 |
|---|---|---|
| ⛵ [汉字帆船](hanzi/) | `http://<IP>:8090/hanzi/` | 听读音，从河里的小帆船上找出写着这个字的船，点它击沉；200 个字分 3 个模块，首屏可多选模块组成本轮字库 |
| 🧮 [数学方块](math/) | `http://<IP>:8090/math/` | 十以内的加法、减法、拆分与合成，答对小方块会演示过程 |

打开根地址 `http://<IP>:8090/` 会先看到**选择页**，点卡片进入对应的游戏；
每个游戏的首屏也有「⌂ 返回选择游戏」。

- 技术：纯静态网页，零依赖、零构建，不需要 npm install
- 支持设备：电脑（鼠标）＋ iPad / 安卓平板（触摸），平板上体验最佳
- 详细玩法、参数、常见问题见各自目录下的 `README.md`

---

## 一、三步启动

```bash
# 1) 进入目录
cd ~/Downloads/learn-game

# 2) 启动本地服务（8090 端口，允许局域网访问）
python3 -m http.server 8090 --bind 0.0.0.0

# 3) 浏览器打开
#    本机：    http://localhost:8090
#    局域网：  http://<本机内网IP>:8090
```

**更简单的方式**：双击目录下的 `start.command`（macOS），它会自动找可用端口、打印访问地址和二维码。
第一次双击若提示「无法打开，因为来自身份不明的开发者」，右键点击文件 → 选「打开」即可。

> 必须用 `--bind 0.0.0.0`，否则只有本机 127.0.0.1 能访问，平板连不上。

## 二、局域网共享 / 平板接入

1. 查本机内网 IP（macOS）：`ipconfig getifaddr en0`（取不到就试 en1 / en2）
2. 平板与电脑必须连**同一个 Wi-Fi**
3. iPad Safari / 安卓平板地址栏输入 `http://192.168.x.x:8090`（注意是 **http**）
4. macOS 首次启动会弹窗询问「是否允许 Python 接收传入网络连接」，请点**允许**
5. `start.command` 装了 `qrencode` 时会直接打印二维码：`brew install qrencode`

**平板打不开的排查顺序**：服务还在不在跑 → 是不是同一个 Wi-Fi（访客网络通常互不相通）
→ 路由器是否开了 AP 隔离 → 网址是不是写成了 https → macOS 防火墙弹窗是不是点了「拒绝」

## 三、目录结构

```
learn-game/
├── index.html         入口选择页（两个游戏的卡片入口）
├── start.command      macOS 双击启动脚本
├── README.md          本文件
├── hanzi/             ⛵ 汉字帆船（识字游戏，详见 hanzi/README.md）
│   ├── index.html / style.css / config.js / data.js / audio.js / game.js
│   ├── generate_audio.py     重新生成朗读音频
│   └── audio/                200 个字的神经网络语音
└── math/              🧮 数学方块（十以内加减法，详见 math/README.md）
    ├── index.html / style.css / config.js / audio.js / math.js
    ├── generate_math_audio.py   重新生成朗读音频
    └── audio/                    499 句的神经网络语音（约 7 MB）
```

两个游戏互相独立、各自成套，改一个不会影响另一个。

## 四、Windows 用户

```bat
cd %USERPROFILE%\Downloads\learn-game
python -m http.server 8090 --bind 0.0.0.0
```

查本机 IP：命令行执行 `ipconfig`，找「IPv4 地址」那一行（一般是 192.168.x.x）。

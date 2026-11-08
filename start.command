#!/bin/bash
# 汉字帆船 - 一键启动（macOS 双击即可运行）
# 启动后局域网内的电脑 / iPad / 安卓平板都能通过浏览器访问

cd "$(dirname "$0")" || exit 1

PORT=8090

# 找一个可用端口（8090 被占用就往后顺延）
while lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; do
  PORT=$((PORT + 1))
done

# 本机内网 IP
IP=$(ipconfig getifaddr en0 2>/dev/null)
[ -z "$IP" ] && IP=$(ipconfig getifaddr en1 2>/dev/null)
[ -z "$IP" ] && IP=$(ipconfig getifaddr en2 2>/dev/null)

echo ""
echo "  🎮  学习小游戏 启动中..."
echo "  ------------------------------------------------------------"
echo "  本机打开：      http://localhost:$PORT"
if [ -n "$IP" ]; then
  echo "  平板/其他电脑： http://$IP:$PORT"
else
  echo "  （没能自动取到内网 IP，请到「系统设置 - 网络」里查看）"
fi
echo ""
echo "  打开后是选择页，点卡片进入："
echo "    ⛵ 汉字帆船（识字）   http://localhost:$PORT/hanzi/"
echo "    🧮 数学方块（算数）   http://localhost:$PORT/math/"
echo "  ------------------------------------------------------------"
echo "  提示：iPad/平板请与电脑连同一个 Wi-Fi，横屏打开上面的地址。"
echo "        首次启动 macOS 可能弹窗询问是否允许 Python 接收网络，点「允许」。"
echo ""

# 有 qrencode 就打印二维码，iPad 扫一下直接打开
if command -v qrencode >/dev/null 2>&1 && [ -n "$IP" ]; then
  echo "  扫码打开："
  qrencode -t ANSIUTF8 "http://$IP:$PORT"
  echo ""
fi

echo "  停止服务：在本窗口按 Ctrl + C"
echo ""

python3 -m http.server "$PORT" --bind 0.0.0.0

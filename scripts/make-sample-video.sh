#!/usr/bin/env bash
# 生成用于自测的示例视频（需本机安装 ffmpeg）：
#   12 秒、30fps；4000ms–8000ms（含起点、不含终点）画面被水平镜像。
#   左上角烧录原片时间戳——镜像段内时间戳会反过来，便于肉眼确认镜像边界；
#   左侧有一个始终朝左的箭头（镜像段内在原片中表现为朝右），
#   便于验证“方向标注 + 镜像段翻转预览 + 提示随画面翻转”。
#
# 用法：scripts/make-sample-video.sh [输出文件.mp4]
set -euo pipefail

OUT="${1:-sample-mirrored.mp4}"

ffmpeg -y \
  -f lavfi -i "color=c=0x203040:size=640x360:rate=30:duration=12" \
  -vf "\
drawbox=x=40:y=150:w=140:h=64:c=0x4f8cff@0.9:t=fill,\
drawtext=text='FACE << LEFT':fontsize=30:fontcolor=white:x=48:y=165,\
drawtext=text='t=%{pts\\:hms}':fontsize=28:fontcolor=white:box=1:boxcolor=black@0.6:x=10:y=10,\
hflip=enable='between(t\\,4\\,8)',\
drawtext=text='MIRRORED 4s-8s':fontsize=24:fontcolor=0xff6b64:box=1:boxcolor=black@0.6:x=10:y=316:enable='between(t\\,4\\,8)',\
format=yuv420p" \
  -c:v libx264 -preset veryfast -movflags +faststart \
  "$OUT"

echo "已生成 $OUT"
echo "镜像段：4000–8000ms（含起点、不含终点）；箭头在原片 4–8s 内朝右、其余朝左。"

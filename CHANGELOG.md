# Changelog

## v0.4.0

- 从 v3 重构为可离线启动的移动优先 PWA，保留设置迁移及独立的清单排序和缩放记忆。
- 摄像头以 JSON 管理，加入可配置动态图源适配器、LTA 开放数据和可选 Cloudflare Worker。
- 以内嵌 UTC+8 时间戳识别判断画面新鲜度，提供独立 ROI、错误分类和照片与 OCR 缓存。
- 加入 GitHub Pages 发布工作流、真实画面验收脚本及有限速和缓存的授权 Worker。

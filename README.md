# Checkpoint View

轻量关卡 CCTV 网页，基于原始 `checkpoint-v3.html` 重构。「全部」直接显示可用图源。默认建立空的「去」「回」清单，可在设置管理并同时显示多个清单。排序区可复制摄像头，每个副本独立保存缩放。标记 cp 为 Checkpoint（LTA），btj 为 Beat the Jam。应用无需登录。

## 本地预览和验收

```sh
python scripts/preview.py
npm test
```

在浏览器打开 `http://127.0.0.1:8765/flash-cam/`。网页模块、离线缓存和 PWA 使用 HTTP/HTTPS 环境。旧版 v3 可从原页面导出设置，再在新站导入。浏览器按来源隔离 LocalStorage 和 IndexedDB，旧版 `file://` 与 Pages 之间需用 JSON 迁移。同来源打开时，应用会读取原来的 `checkpoint-view` 设置并迁移。

浏览器验收脚本需安装 Playwright 并下载 Chromium，或以 `CHROME_BIN` 指定已安装的 Chromium/Chrome/Edge。启动本地预览后运行 `node tests/browser.mjs`。在本地测试版本更新时可设置 `TEST_PWA_UPDATE=1`。脚本用真实图源图片执行验收。需要断网复验时可将实际测试下载的 JPEG 放入独立目录并通过 `CCTV_FIXTURES` 指向该目录。测试图片和截图均不属于发布文件。

## 结构

- `site/` 是实际部署目录。摄像头目录见 `site/cameras.json`，刷新和缓存见 `frames.js`、`db.js`、`sw.js`。
- `providers.js` 负责解析动态图源。增加接口时，在 `cameras.json` 添加 provider 与摄像头 ID，并按需要增加返回 HTTPS 图片地址的适配器。LTA API 按该图源建议设置 60 秒下限。自定义图源可在设置中调整刷新下限。
- `ocr.js` 把浏览器能读取的原图交给 Tesseract.js 后台 Worker。摄像头的 ROI 可直接在原图框选，或手动微调百分比。识别结果以图片 SHA-256 和 ROI 为键缓存。应用的缩放不改变识别结果。
- `worker/` 是独立的 Cloudflare Workers 服务。正式站预设使用 Worker 读取 LTA 图片。可在设置中替换 Worker 地址，清空后恢复预设。
- `.github/workflows/pages.yml` 在 `main` 提交后跑测试并发布 `site/`。GitHub 仓库需启用 **Settings → Pages → Source → GitHub Actions**。提交版本前同步 `package.json`、`site/sw.js`、`CHANGELOG.md`，并打对应 Git 标签。

## 图源现况

2026-12-04（新加坡时间）逐一检查了 12 个 Beat the Jam 候选。12 个都返回 HTTP 200/JPEG，此轮带 `Origin` 的请求也都收到 `Access-Control-Allow-Origin: *`。其中 `jb2sg2link.jpg`、`jb2sg2link2.jpg` 和 `sg2jb2link.jpg` 是上游 `CAM DOWN` 图片，`jb2sgbsic1.jpg` 的画面时间为 2025-11-12。三个 CAM DOWN 图源保留旧设置识别用的 ID。新收藏目录包含其余 9 路及 4 路 LTA 开放数据摄像头。

Beat the Jam 以浏览器直接加载，Worker 的默认允许清单仅有 LTA 图片地址和 BSI 这一张图。若运营方要求停用第三方嵌入，应在公开目录中停用相关图源并使用获授权来源。LTA 部分原图没有可见拍摄时间，也可能拒绝跨域像素读取。界面保留原画面并显示灰色状态。对没有 CORS 的图源，浏览器也拿不到 403/429 HTTP 状态及 `Retry-After`。该路径会显示网络或图片错误，并应用退避。Worker 可为已授权域名提供这些响应头。

LTA Traffic Images 由新加坡 Land Transport Authority 提供，依据 [数据集说明与开放数据许可](https://data.gov.sg/datasets/d_6cdb6b405b25aaaacbaf7689bcc6fae0/view) 使用。

## Cloudflare Worker

正式站會使用內建圖片讀取服務。部署自己的實例時可使用以下步驟。

1. 进入 `worker`，安装最新版 Wrangler 并登录有 Workers 权限的 Cloudflare 账户。例：`npx wrangler login`。
2. 编辑 `worker/wrangler.toml` 的 `ALLOWED_ORIGINS`，填实际 Pages 来源，如 `https://porp-cc.github.io`，不含项目子路径。多个来源用逗号分隔。本地测试可加 `http://127.0.0.1:8765`。
3. `ALLOWED_SOURCES` 采用域名到路径前缀数组的 JSON，默认只允许 `images.data.gov.sg` 下的 `/api/traffic-images/`，以及 BSI 的 `d11n1mem5q9w3d.cloudfront.net/jb2sgbsic1.jpg`（CloudFront 为这张图缓存了不含 CORS 标头的压缩版本，浏览器无法直接读取像素）。新增地址前确认提供方允许代理。按账户环境设置专属 `namespace_id`，默认每个客户端 IP 和每个上游域名分别限制为每边缘位置每分钟 120 次。
4. 在 `worker` 运行 `npx wrangler deploy`。复制生成的 HTTPS Worker 地址，填入网页 **设置 → Cloudflare Worker 地址** 并保存。
5. 在「去」或「回」添加一台 LTA 摄像头，检查画面可见并查看时间状态。自定义图源还需要在该摄像头设置中启用已授权的 Worker 读取。控制台测试可从允许来源对 Worker 发出带 `url` 查询参数的 GET。Worker 使用精确域名及路径前缀允许清单，拒绝重定向，仅接受有限大小的栅格图片，缓存最多 30 秒并遵循上游缓存限制。

## 使用细节

- 图卡可单指上下滚动页面，两指缩放和平移。已放大的图卡可单指左右拖动。全屏可任意拖动，1× 时可横向滑动换图。键盘也可用方向键换图，用 `+`、`-` 或 `0` 调整缩放。双击或双点可恢复上次变换。
- 在后台暂停调度，回到前台按到期时间检查。重复图片保留画面和 OCR 结果。网络失败时保留与该来源对应的最后可用图片。
- 完整設定可從剪貼簿或 JSON 檔案匯入與匯出。包含清單、順序、圖源、OCR、縮放與偏好。私人同步的配對碼留在已配對的裝置。框选区域使用 IndexedDB 按图源保存，并随设置 JSON 导出。在「分享 OCR 設定」可直接复制并贴上 OCR JSON，只套用区域。画面缓存由浏览器管理。

### 私人 OCR 同步

在設定的「私人 OCR 同步」建立備份，並把配對碼存進密碼管理器。在新裝置輸入一次配對碼即可載入區域和時間顯示偏好。之後開啟頁面會自動檢查更新。本機清單、圖片名稱、縮放和照片不會加入同步備份。

瀏覽器以 HKDF 從隨機 256 位元配對碼分別衍生存取憑證和 AES-GCM 加密金鑰。Worker 僅保存密文，一致性由同一配對的 SQLite Durable Object 和版本檢查維護。公開的 HTTPS 路由無法列舉備份，並限制請求和建立頻率。遺失配對碼且所有已配對裝置皆不可用時，無法復原備份。配對碼應保存在密碼管理器，適合個人裝置使用。

沒有內嵌時間的圖源可以改顯示可讀取的 HTTP Last-Modified。「來源更新」表示來源回報的檔案更新時間。BSI 在「全部」與選圖清單皆可使用，依一般刷新頻率更新。

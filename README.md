# 找件助手

给工业零件采购人员使用的手机端 PWA。工作人员可以把客户图片和文字描述一起录入，核对系统提取出的产品信息，在淘宝或 1688 搜索候选商品，记录匹配情况，并整理店家关于库存、发票和运费的回复。

## 主要功能

- 同时接收客户文字描述和最多 8 张图片
- 在手机本地进行中英文 OCR
- 合并图文中的品名、品牌、型号、数量和规格
- 对图文冲突或疑似 OCR 错字进行提醒
- 生成多组淘宝和 1688 搜索关键词
- 对人工录入的候选商品计算匹配分
- 生成标准询价话术
- 提取客服回复中的库存、价格、发票和运费
- 在当前设备保存历史任务
- 导出 CSV 报价记录

## 部署到 GitHub Pages

压缩包必须先解压，再把里面的文件上传到 GitHub 仓库。只上传 ZIP 文件本身不会运行网站。

1. 在 GitHub 新建一个仓库，例如 `part-finder-pwa`。
2. 解压本项目，将解压后的全部文件上传到仓库根目录。
3. 打开仓库的 **Settings → Pages**。
4. 在 **Build and deployment** 的 Source 中选择 **GitHub Actions**。
5. 打开仓库的 **Actions** 页面，等待 `Deploy PWA to GitHub Pages` 完成。
6. 部署地址通常为 `https://你的用户名.github.io/仓库名/`。

之后每次更新仓库的 `main` 分支，GitHub 会自动重新部署。

## iPhone 使用

1. 用 Safari 打开部署地址。
2. 点击 Safari 的“分享”按钮。
3. 选择“添加到主屏幕”。
4. 以后直接点击“找件助手”图标使用。

第一次识别图片时需要下载 OCR 语言文件，可能需要几十秒。任务记录保存在当前浏览器中，清除 Safari 网站数据会同时清除记录，重要任务请导出 CSV。

## 本地开发

需要 Node.js 22 或更新版本。

```bash
npm ci
npm run dev
```

GitHub Pages 静态版本构建：

```bash
NEXT_PUBLIC_BASE_PATH=/仓库名 npm run build:github
```

构建结果位于 `out/`。

# 博客静态资产目录（与 R2 自动同步）

本目录下的文件与 Cloudflare R2 存储桶 `imken-blog-static`（`https://blog-sa.imken.moe`）保持同步：

- `assets/uploads/2026/12/example.webp` → `https://blog-sa.imken.moe/uploads/2026/12/example.webp`
- 推送新增、修改或删除的文件后，GitHub Actions（`.github/workflows/sync-assets-r2.yml`）会自动将变更同步到 R2。
- 也可直接在 `/editor` 的「静态资产」面板中浏览、上传、插入文章、设为头图或删除资产。

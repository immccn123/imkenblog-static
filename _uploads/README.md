# 待自动同步到 R2 的增量媒体目录

写新文章时（本地或 `vscode.dev` / `github.dev`），直接把图片或附件拖进本目录，在 Markdown 里引用：

```markdown
![图片说明](/_uploads/example.png)
```

`git push` 到主分支后，GitHub Actions（`.github/workflows/sync-uploads-r2.yml`）会自动：
1. 将位图压缩转换为 `.webp`（GIF/SVG/非图片保持原格式）并按内容哈希命名为 `uploads/YYYY/MM/<hash>.<ext>`；
2. 上传至 Cloudflare R2（`imken-blog-static`），设置 1 年不可变缓存头；
3. 自动把 `src/content/blog/` 中对应的 `/_uploads/...` 替换为 `https://blog-sa.imken.moe/uploads/...`；
4. 删除本目录中的原文件并自动提交回仓库。

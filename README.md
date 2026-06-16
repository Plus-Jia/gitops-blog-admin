# gitops-blog-admin

Content editing application.

## Current Features

- React single page CMS
- Article list
- Create, edit, and delete posts
- Edit frontmatter fields
- Edit Markdown / MDX body
- Upload cover images
- Save posts as MDX
- Local content driver for development
- GitHub Contents API driver for deployment

## Run Locally

Default local mode reads and writes `../gitops-blog-content`:

```bash
npm run dev
```

Open:

```text
http://127.0.0.1:3000
```

Build the React UI:

```bash
npm run build
```

## API

- `GET /api/posts`
- `GET /api/posts/:slug`
- `POST /api/posts`
- `PUT /api/posts/:slug`
- `DELETE /api/posts/:slug`
- `POST /api/uploads`

## GitHub Mode

Set these environment variables:

```bash
ADMIN_TOKEN=change-me
CONTENT_DRIVER=github
GITHUB_TOKEN=...
GITHUB_OWNER=your-org
GITHUB_CONTENT_REPO=gitops-blog-content
GITHUB_CONTENT_BRANCH=main
```

Then run:

```bash
npm start
```

The backend uses GitHub Contents API. It does not write to a database.

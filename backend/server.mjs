import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';

const port = Number(process.env.PORT ?? 3000);
const contentDriver = process.env.CONTENT_DRIVER ?? 'local';
const contentRoot = resolve(process.env.CONTENT_ROOT ?? '../gitops-blog-content');
const frontendRoot = resolve(process.env.FRONTEND_DIST ?? 'frontend/dist');
const frontendFallbackRoot = resolve('frontend');
const branch = process.env.GITHUB_CONTENT_BRANCH ?? 'main';
const adminToken = process.env.ADMIN_TOKEN;

const contentTypes = {
	'.css': 'text/css; charset=utf-8',
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.svg': 'image/svg+xml',
};

function slugify(value) {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

function yamlScalar(value) {
	if (value === null || value === undefined || value === '') return '';
	if (typeof value === 'boolean') return String(value);
	if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
	return JSON.stringify(String(value));
}

function serializePost(post) {
	const tags = Array.isArray(post.tags) ? post.tags : [];
	const frontmatter = [
		'---',
		`title: ${yamlScalar(post.title)}`,
		`description: ${yamlScalar(post.description)}`,
		`pubDate: ${yamlScalar(post.pubDate)}`,
		post.updatedDate ? `updatedDate: ${yamlScalar(post.updatedDate)}` : null,
		`tags: [${tags.map((tag) => yamlScalar(tag)).join(', ')}]`,
		`category: ${yamlScalar(post.category)}`,
		post.cover ? `cover: ${yamlScalar(post.cover)}` : null,
		`draft: ${Boolean(post.draft)}`,
		`featured: ${Boolean(post.featured)}`,
		'---',
	]
		.filter(Boolean)
		.join('\n');

	return `${frontmatter}\n\n${post.body ?? ''}\n`;
}

function parseValue(value) {
	const trimmed = value.trim();
	if (trimmed === 'true') return true;
	if (trimmed === 'false') return false;
	if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
		const inner = trimmed.slice(1, -1).trim();
		if (!inner) return [];
		return inner.split(',').map((item) => item.trim().replace(/^["']|["']$/g, ''));
	}
	return trimmed.replace(/^["']|["']$/g, '');
}

function parsePost(slug, source) {
	const match = source.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
	const data = {};
	let body = source;

	if (match) {
		body = match[2].trimEnd();
		for (const line of match[1].split('\n')) {
			const index = line.indexOf(':');
			if (index === -1) continue;
			data[line.slice(0, index).trim()] = parseValue(line.slice(index + 1));
		}
	}

	return {
		slug,
		title: data.title || slug,
		description: data.description || '',
		pubDate: data.pubDate || new Date().toISOString().slice(0, 10),
		updatedDate: data.updatedDate || '',
		tags: Array.isArray(data.tags) ? data.tags : [],
		category: data.category || '',
		cover: data.cover || '',
		draft: Boolean(data.draft),
		featured: Boolean(data.featured),
		body,
	};
}

function validatePost(input) {
	const slug = slugify(input.slug || input.title || '');
	if (!slug) throw new Error('Slug is required');
	if (!input.title) throw new Error('Title is required');

	return {
		...input,
		slug,
		tags: Array.isArray(input.tags) ? input.tags : [],
		draft: Boolean(input.draft),
		featured: Boolean(input.featured),
	};
}

function sendJson(response, status, body) {
	response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
	response.end(JSON.stringify(body));
}

function isAuthorized(request) {
	if (!adminToken) return true;
	const bearer = request.headers.authorization?.replace(/^Bearer\s+/i, '');
	return request.headers['x-admin-token'] === adminToken || bearer === adminToken;
}

async function readJson(request) {
	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

async function readMultipartFile(request) {
	const contentType = request.headers['content-type'] || '';
	const boundary = contentType.match(/boundary=(.+)$/)?.[1];
	if (!boundary) throw new Error('Expected multipart/form-data');

	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	const body = Buffer.concat(chunks);
	const marker = Buffer.from(`--${boundary}`);
	const parts = body.toString('binary').split(marker.toString('binary'));
	let file;
	let slug = 'cover';
	let kind = 'cover';

	for (const part of parts) {
		if (!part.includes('Content-Disposition')) continue;
		const [rawHeaders, rawContent = ''] = part.split('\r\n\r\n');
		const name = rawHeaders.match(/name="([^"]+)"/)?.[1];
		const filename = rawHeaders.match(/filename="([^"]+)"/)?.[1];
		const content = Buffer.from(rawContent.replace(/\r\n--$/, '').replace(/\r\n$/, ''), 'binary');
		if (name === 'slug') slug = slugify(content.toString('utf8')) || 'cover';
		if (name === 'kind') kind = content.toString('utf8').trim() || 'cover';
		if (name === 'file' && filename) file = { filename, content };
	}

	if (!file) throw new Error('File is required');
	return { slug, kind, file };
}

async function githubRequest(path, options = {}) {
	const token = process.env.GITHUB_TOKEN;
	const owner = process.env.GITHUB_OWNER;
	const repo = process.env.GITHUB_CONTENT_REPO;
	if (!token || !owner || !repo) {
		throw new Error('Missing GitHub configuration');
	}

	const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${path}`, {
		...options,
		headers: {
			accept: 'application/vnd.github+json',
			authorization: `Bearer ${token}`,
			'content-type': 'application/json',
			'x-github-api-version': '2022-11-28',
			...options.headers,
		},
	});

	if (!response.ok) {
		const body = await response.json().catch(() => ({}));
		throw new Error(body.message || `GitHub API failed: ${response.status}`);
	}
	return response.json();
}

const localStore = {
	async listPosts() {
		const postsDir = resolve(contentRoot, 'posts');
		const files = await readdir(postsDir);
		const posts = await Promise.all(
			files
				.filter((file) => file.endsWith('.mdx'))
				.map(async (file) => parsePost(file.replace(/\.mdx$/, ''), await readFile(join(postsDir, file), 'utf8'))),
		);
		return posts.sort((a, b) => String(b.pubDate).localeCompare(String(a.pubDate)));
	},
	async getPost(slug) {
		return parsePost(slug, await readFile(resolve(contentRoot, 'posts', `${slug}.mdx`), 'utf8'));
	},
	async savePost(post, previousSlug) {
		const next = validatePost(post);
		const postsDir = resolve(contentRoot, 'posts');
		await mkdir(postsDir, { recursive: true });
		if (previousSlug && previousSlug !== next.slug) {
			await rm(resolve(postsDir, `${previousSlug}.mdx`), { force: true });
		}
		await writeFile(resolve(postsDir, `${next.slug}.mdx`), serializePost(next));
		return { post: next, commit: { message: `local: save ${next.slug}` } };
	},
	async deletePost(slug) {
		await rm(resolve(contentRoot, 'posts', `${slug}.mdx`), { force: true });
		return { commit: { message: `local: delete ${slug}` } };
	},
	async upload(slug, kind, file) {
		const ext = extname(file.filename) || '.png';
		const filename = `${Date.now()}${ext}`;
		const baseDir = kind === 'body' ? 'posts' : 'covers';
		const targetDir = resolve(contentRoot, 'uploads', baseDir, slug);
		await mkdir(targetDir, { recursive: true });
		await writeFile(resolve(targetDir, filename), file.content);
		return { url: `/uploads/${baseDir}/${slug}/${filename}` };
	},
};

const githubStore = {
	async listPosts() {
		const files = await githubRequest(`posts?ref=${branch}`);
		const posts = await Promise.all(
			files
				.filter((file) => file.name.endsWith('.mdx'))
				.map(async (file) => this.getPost(file.name.replace(/\.mdx$/, ''))),
		);
		return posts.sort((a, b) => String(b.pubDate).localeCompare(String(a.pubDate)));
	},
	async getPost(slug) {
		const file = await githubRequest(`posts/${slug}.mdx?ref=${branch}`);
		const source = Buffer.from(file.content, 'base64').toString('utf8');
		return parsePost(slug, source);
	},
	async getSha(path) {
		try {
			const file = await githubRequest(`${path}?ref=${branch}`);
			return file.sha;
		} catch {
			return undefined;
		}
	},
	async savePost(post, previousSlug) {
		const next = validatePost(post);
		const path = `posts/${next.slug}.mdx`;
		const sha = await this.getSha(path);
		const result = await githubRequest(path, {
			method: 'PUT',
			body: JSON.stringify({
				branch,
				message: `${sha ? 'Update' : 'Create'} post: ${next.slug}`,
				content: Buffer.from(serializePost(next)).toString('base64'),
				sha,
			}),
		});
		if (previousSlug && previousSlug !== next.slug) await this.deletePost(previousSlug);
		return { post: next, commit: result.commit };
	},
	async deletePost(slug) {
		const path = `posts/${slug}.mdx`;
		const sha = await this.getSha(path);
		if (!sha) return { commit: { message: 'Already deleted' } };
		const result = await githubRequest(path, {
			method: 'DELETE',
			body: JSON.stringify({ branch, message: `Delete post: ${slug}`, sha }),
		});
		return { commit: result.commit };
	},
	async upload(slug, kind, file) {
		const ext = extname(file.filename) || '.png';
		const baseDir = kind === 'body' ? 'posts' : 'covers';
		const path = `uploads/${baseDir}/${slug}/${Date.now()}${ext}`;
		await githubRequest(path, {
			method: 'PUT',
			body: JSON.stringify({
				branch,
				message: `Upload image: ${path}`,
				content: file.content.toString('base64'),
			}),
		});
		return { url: `/${path}` };
	},
};

const store = contentDriver === 'github' ? githubStore : localStore;

async function sendStatic(request, response) {
	const url = new URL(request.url ?? '/', `http://${request.headers.host}`);
	const requestedPath = normalize(decodeURIComponent(url.pathname));
	const roots = [frontendRoot, frontendFallbackRoot];

	for (const root of roots) {
		const filePath = requestedPath === '/' ? join(root, 'index.html') : join(root, requestedPath);
		if (!filePath.startsWith(root)) continue;
		try {
			const fileStat = await stat(filePath);
			if (!fileStat.isFile()) continue;
			response.writeHead(200, {
				'content-type': contentTypes[extname(filePath)] ?? 'application/octet-stream',
			});
			createReadStream(filePath).pipe(response);
			return;
		} catch {}
	}

	response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
	createReadStream(join(frontendFallbackRoot, 'index.html')).pipe(response);
}

createServer(async (request, response) => {
	try {
		const url = new URL(request.url ?? '/', `http://${request.headers.host}`);
		const postMatch = url.pathname.match(/^\/api\/posts\/([^/]+)$/);

		if (url.pathname === '/api/health') {
			sendJson(response, 200, {
				ok: true,
				service: 'gitops-blog-admin',
				driver: contentDriver,
				authRequired: Boolean(adminToken),
			});
			return;
		}
		if (url.pathname.startsWith('/api/') && !isAuthorized(request)) {
			sendJson(response, 401, { error: 'Unauthorized' });
			return;
		}
		if (request.method === 'GET' && url.pathname === '/api/posts') {
			const posts = await store.listPosts();
			sendJson(response, 200, { posts: posts.map(({ body, ...post }) => post) });
			return;
		}
		if (request.method === 'GET' && postMatch) {
			sendJson(response, 200, { post: await store.getPost(decodeURIComponent(postMatch[1])) });
			return;
		}
		if (request.method === 'POST' && url.pathname === '/api/posts') {
			sendJson(response, 201, await store.savePost(await readJson(request)));
			return;
		}
		if (request.method === 'PUT' && postMatch) {
			sendJson(response, 200, await store.savePost(await readJson(request), decodeURIComponent(postMatch[1])));
			return;
		}
		if (request.method === 'DELETE' && postMatch) {
			sendJson(response, 200, await store.deletePost(decodeURIComponent(postMatch[1])));
			return;
		}
		if (request.method === 'POST' && url.pathname === '/api/uploads') {
			const { slug, kind, file } = await readMultipartFile(request);
			sendJson(response, 201, await store.upload(slug, kind, file));
			return;
		}

		await sendStatic(request, response);
	} catch (error) {
		sendJson(response, 500, { error: error.message });
	}
}).listen(port, () => {
	console.log(`gitops-blog-admin listening on http://127.0.0.1:${port}`);
	console.log(`content driver: ${contentDriver}`);
});

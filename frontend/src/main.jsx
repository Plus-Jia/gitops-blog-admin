import { createRoot } from 'react-dom/client';
import { useEffect, useMemo, useState } from 'react';
import './styles.css';

const today = () => new Date().toISOString().slice(0, 10);

const emptyPost = {
	slug: '',
	title: '',
	description: '',
	pubDate: today(),
	updatedDate: today(),
	tags: [],
	category: '云原生',
	cover: '',
	draft: false,
	featured: false,
	body: '',
};

async function api(path, options = {}) {
	const token = localStorage.getItem('adminToken') || '';
	const response = await fetch(path, {
		headers: {
			...(options.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
			...(token ? { 'x-admin-token': token } : {}),
			...options.headers,
		},
		...options,
	});
	const body = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(body.error || `Request failed: ${response.status}`);
	return body;
}

function slugify(value) {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

function App() {
	const [posts, setPosts] = useState([]);
	const [selectedSlug, setSelectedSlug] = useState('');
	const [draft, setDraft] = useState(emptyPost);
	const [status, setStatus] = useState('');
	const [loading, setLoading] = useState(true);
	const [token, setToken] = useState(() => localStorage.getItem('adminToken') || '');
	const isExisting = useMemo(
		() => posts.some((post) => post.slug === selectedSlug),
		[posts, selectedSlug],
	);

	async function loadPosts(nextSlug = selectedSlug) {
		setLoading(true);
		const data = await api('/api/posts');
		setPosts(data.posts);
		setLoading(false);
		if (!nextSlug && data.posts[0]) await openPost(data.posts[0].slug);
	}

	async function openPost(slug) {
		const data = await api(`/api/posts/${encodeURIComponent(slug)}`);
		setSelectedSlug(data.post.slug);
		setDraft(data.post);
		setStatus('');
	}

	function createPost() {
		setSelectedSlug('');
		setDraft({ ...emptyPost, pubDate: today(), updatedDate: today() });
		setStatus('正在创建新文章');
	}

	function updateField(field, value) {
		setDraft((current) => ({
			...current,
			[field]: value,
			...(field === 'title' && !isExisting && !current.slug ? { slug: slugify(value) } : {}),
		}));
	}

	function saveToken(value) {
		setToken(value);
		localStorage.setItem('adminToken', value);
	}

	async function savePost() {
		setStatus('保存中...');
		const path = isExisting ? `/api/posts/${encodeURIComponent(selectedSlug)}` : '/api/posts';
		const data = await api(path, {
			method: isExisting ? 'PUT' : 'POST',
			body: JSON.stringify(draft),
		});
		setSelectedSlug(data.post.slug);
		setDraft(data.post);
		setStatus(`已保存：${data.commit?.message || data.post.slug}`);
		await loadPosts(data.post.slug);
	}

	async function deletePost() {
		if (!isExisting || !confirm(`删除文章 ${selectedSlug}？`)) return;
		setStatus('删除中...');
		await api(`/api/posts/${encodeURIComponent(selectedSlug)}`, { method: 'DELETE' });
		setSelectedSlug('');
		setDraft(emptyPost);
		setStatus('已删除');
		await loadPosts('');
	}

	async function uploadCover(event) {
		const file = event.target.files?.[0];
		if (!file) return;
		const formData = new FormData();
		formData.append('file', file);
		formData.append('slug', draft.slug || slugify(draft.title) || 'cover');
		formData.append('kind', 'cover');
		setStatus('上传中...');
		const data = await api('/api/uploads', { method: 'POST', body: formData });
		updateField('cover', data.url);
		setStatus(`已上传：${data.url}`);
		event.target.value = '';
	}

	async function uploadBodyImage(event) {
		const file = event.target.files?.[0];
		if (!file) return;
		const formData = new FormData();
		const slug = draft.slug || slugify(draft.title) || 'post';
		formData.append('file', file);
		formData.append('slug', slug);
		formData.append('kind', 'body');
		setStatus('正文图片上传中...');
		const data = await api('/api/uploads', { method: 'POST', body: formData });
		const alt = file.name.replace(/\.[^.]+$/, '');
		const imageMarkdown = `\n\n![${alt}](${data.url})\n`;
		updateField('body', `${draft.body || ''}${imageMarkdown}`);
		setStatus(`已插入正文图片：${data.url}`);
		event.target.value = '';
	}

	useEffect(() => {
		loadPosts('').catch((error) => {
			setLoading(false);
			setStatus(error.message);
		});
	}, []);

	return (
		<div className="app-shell">
			<aside className="sidebar">
				<div className="sidebar-header">
					<div>
						<p className="eyebrow">GitOps CMS</p>
						<h1>文章管理</h1>
					</div>
					<button onClick={createPost}>新建</button>
				</div>
				{loading ? (
					<p className="muted">加载中...</p>
				) : (
					<nav className="post-list">
						{posts.map((post) => (
							<button
								className={post.slug === selectedSlug ? 'active' : ''}
								key={post.slug}
								onClick={() => openPost(post.slug).catch((error) => setStatus(error.message))}
							>
								<span>{post.title}</span>
								<small>{post.slug}</small>
							</button>
						))}
					</nav>
				)}
			</aside>

			<main className="editor">
				<div className="toolbar">
					<div>
						<p className="eyebrow">{isExisting ? 'Edit Post' : 'Create Post'}</p>
						<h2>{draft.title || '未命名文章'}</h2>
					</div>
					<div className="actions">
						<input
							className="token-input"
							placeholder="Admin Token"
							type="password"
							value={token}
							onChange={(event) => saveToken(event.target.value)}
						/>
						<button className="secondary" onClick={deletePost} disabled={!isExisting}>
							删除
						</button>
						<button onClick={() => savePost().catch((error) => setStatus(error.message))}>
							保存
						</button>
					</div>
				</div>

				{status && <p className="status">{status}</p>}

				<section className="form-grid">
					<label>
						标题
						<input value={draft.title} onChange={(event) => updateField('title', event.target.value)} />
					</label>
					<label>
						Slug
						<input value={draft.slug} onChange={(event) => updateField('slug', slugify(event.target.value))} />
					</label>
					<label className="wide">
						摘要
						<textarea rows="3" value={draft.description} onChange={(event) => updateField('description', event.target.value)} />
					</label>
					<label>
						发布日期
						<input type="date" value={draft.pubDate} onChange={(event) => updateField('pubDate', event.target.value)} />
					</label>
					<label>
						更新日期
						<input type="date" value={draft.updatedDate || ''} onChange={(event) => updateField('updatedDate', event.target.value)} />
					</label>
					<label>
						分类
						<input value={draft.category} onChange={(event) => updateField('category', event.target.value)} />
					</label>
					<label>
						标签
						<input
							value={draft.tags.join(', ')}
							onChange={(event) =>
								updateField(
									'tags',
									event.target.value.split(',').map((tag) => tag.trim()).filter(Boolean),
								)
							}
						/>
					</label>
					<label className="wide">
						封面
						<div className="cover-row">
							<input value={draft.cover || ''} onChange={(event) => updateField('cover', event.target.value)} />
							<input type="file" accept="image/*" onChange={uploadCover} />
						</div>
					</label>
					<label className="check">
						<input type="checkbox" checked={draft.draft} onChange={(event) => updateField('draft', event.target.checked)} />
						草稿
					</label>
					<label className="check">
						<input type="checkbox" checked={draft.featured} onChange={(event) => updateField('featured', event.target.checked)} />
						精选
					</label>
				</section>

				<section className="body-editor">
					<label>
						<div className="body-label">
							<span>正文 Markdown / MDX</span>
							<span className="body-upload">
								上传正文图片
								<input type="file" accept="image/*" onChange={uploadBodyImage} />
							</span>
						</div>
						<textarea value={draft.body} onChange={(event) => updateField('body', event.target.value)} />
					</label>
				</section>
			</main>
		</div>
	);
}

createRoot(document.getElementById('root')).render(<App />);

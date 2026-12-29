const API = '/api';
const TOKEN_KEY = 'smallStoriesToken';

let token = localStorage.getItem(TOKEN_KEY) || '';
let currentUser = null;
let authMode = 'login';
let editingPostId = null;
let deletingPostId = null;
let pendingWriteAfterAuth = false;
let pendingCommentFocusPostId = null;
let lastFocusedElement = null;

const postsById = new Map();
const commentDrafts = new Map();

const $ = selector => document.querySelector(selector);

const escapeHtml = value =>
  String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));

const initials = name => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean).slice(0, 2);
  const letters = parts.map(part => part[0] || '').join('').toUpperCase();
  return letters || '?';
};

const dateText = date => {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  }).format(parsed);
};

async function request(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(API + path, { ...options, headers });
  } catch {
    throw new Error('Could not reach the server. Check that it is running and try again.');
  }

  const rawText = await response.text();
  let payload = {};
  if (rawText) {
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = {};
    }
  }

  if (!response.ok) {
    if (response.status === 401 && token && !options.skipSessionReset) {
      clearSession();
      closeModals();
      await loadPosts();
      openAuth('login', 'Your session ended. Log in to continue.');
    }
    throw new Error(payload.error || 'Something went wrong. Please try again.');
  }

  return payload;
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2600);
}

function clearSession() {
  token = '';
  localStorage.removeItem(TOKEN_KEY);
  setUser(null);
}

function setUser(user) {
  currentUser = user;
  const firstName = user?.name ? user.name.trim().split(/\s+/)[0] : '';
  $('#welcome').textContent = firstName ? `Hello, ${firstName}` : '';
  $('#login-open').classList.toggle('hidden', Boolean(user));
  $('#signup-open').classList.toggle('hidden', Boolean(user));
  $('#nav-write').classList.toggle('hidden', !user);
  $('#logout').classList.toggle('hidden', !user);
  $('#hero-write-label').textContent = user ? 'Write a story' : 'Write your first post';
}

function rememberFocus() {
  if (document.activeElement instanceof HTMLElement && !document.activeElement.closest('.modal')) {
    lastFocusedElement = document.activeElement;
  }
}

function openAuth(mode = 'login', customSub = '') {
  rememberFocus();
  closeModals({ restoreFocus: false });
  authMode = mode;
  const form = $('#auth-form');
  form.reset();
  $('#auth-error').textContent = '';

  const isRegister = mode === 'register';
  $('#auth-title').textContent = isRegister ? 'Find your words.' : 'Welcome back';
  $('#auth-sub').textContent = customSub || (isRegister ? 'Make a little room for your stories.' : 'Log in to join the conversation.');
  $('#name-wrap').classList.toggle('hidden', !isRegister);
  $('#name-wrap input').required = isRegister;

  const passwordInput = form.querySelector('[name=password]');
  passwordInput.autocomplete = isRegister ? 'new-password' : 'current-password';
  if (isRegister) {
    passwordInput.setAttribute('minlength', '6');
  } else {
    passwordInput.removeAttribute('minlength');
  }

  $('#auth-submit').textContent = isRegister ? 'Create my account' : 'Log in';
  $('#switch-copy').textContent = isRegister ? 'Already a member?' : 'New here?';
  $('#auth-switch').textContent = isRegister ? 'Log in' : 'Create an account';
  $('#auth-modal').classList.remove('hidden');

  const focusField = form.querySelector(isRegister ? '[name=name]' : '[name=email]');
  focusField.focus();
}

function closeModals({ restoreFocus = true } = {}) {
  document.querySelectorAll('.modal').forEach(modal => modal.classList.add('hidden'));
  editingPostId = null;
  deletingPostId = null;
  if (restoreFocus && lastFocusedElement && document.contains(lastFocusedElement)) {
    lastFocusedElement.focus();
    lastFocusedElement = null;
  }
}

function openWriter(postId = null) {
  if (!currentUser) {
    pendingWriteAfterAuth = !postId;
    return openAuth('login', 'Log in to write and publish your story.');
  }

  rememberFocus();
  closeModals({ restoreFocus: false });

  const form = $('#post-form');
  form.reset();
  $('#post-error').textContent = '';

  if (postId) {
    const post = postsById.get(postId);
    if (!post) return toast('Could not find that story.');
    editingPostId = postId;
    $('#write-eyebrow').textContent = 'EDIT STORY';
    $('#write-title').textContent = 'Refine your words.';
    $('#post-submit-label').textContent = 'Save changes';
    form.querySelector('[name=title]').value = post.title || '';
    form.querySelector('[name=content]').value = post.content || '';
  } else {
    editingPostId = null;
    $('#write-eyebrow').textContent = 'A NEW STORY';
    $('#write-title').textContent = 'Put it into words.';
    $('#post-submit-label').textContent = 'Publish story';
  }

  $('#write-modal').classList.remove('hidden');
  form.querySelector('[name=title]').focus();
}

function openDeleteConfirm(postId) {
  const post = postsById.get(postId);
  if (!post) return;
  rememberFocus();
  closeModals({ restoreFocus: false });
  deletingPostId = postId;
  $('#confirm-copy').textContent = `This will permanently remove “${post.title}” and its comments.`;
  $('#confirm-modal').classList.remove('hidden');
  $('#confirm-delete').focus();
}

function saveVisibleCommentDrafts() {
  document.querySelectorAll('.post-card').forEach(card => {
    const input = card.querySelector('.comment-form input[name=content]');
    if (!input) return;
    if (input.value) {
      commentDrafts.set(card.dataset.id, input.value);
    } else {
      commentDrafts.delete(card.dataset.id);
    }
  });
}

function restoreCommentDrafts() {
  document.querySelectorAll('.post-card').forEach(card => {
    const draft = commentDrafts.get(card.dataset.id);
    if (!draft) return;
    const input = card.querySelector('.comment-form input[name=content]');
    if (input) input.value = draft;
  });
}

function postCard(post) {
  const mine = currentUser?.id === post.userId;
  const authorName = post.author?.name || 'Deleted user';
  const isEdited = Boolean(post.updatedAt && post.createdAt && post.updatedAt !== post.createdAt);
  const formattedDate = dateText(post.createdAt);
  const dateLabel = isEdited && formattedDate ? `${formattedDate} · edited` : formattedDate;

  const comments = (post.comments || [])
    .map(comment => {
      const commenter = comment.author?.name || 'Deleted user';
      return `<div class="comment"><b>${escapeHtml(commenter)}</b>${escapeHtml(comment.content)}</div>`;
    })
    .join('');

  return `
    <article class="post-card" data-id="${escapeHtml(post.id)}">
      <div class="post-top">
        <div class="author">
          <span class="avatar">${escapeHtml(initials(authorName))}</span>
          <span>${escapeHtml(authorName)}</span>
        </div>
        <div class="post-meta">
          <span class="post-date">${escapeHtml(dateLabel)}</span>
          ${mine ? `
            <span class="post-actions">
              <button type="button" class="mini-button edit-post">Edit</button>
              <button type="button" class="mini-button delete-post">Delete</button>
            </span>
          ` : ''}
        </div>
      </div>
      <h3>${escapeHtml(post.title)}</h3>
      <div class="post-content">${escapeHtml(post.content)}</div>
      <section class="comment-area">
        <div class="comment-list">${comments}</div>
        <form class="comment-form">
          <input name="content" maxlength="1000" placeholder="Leave a kind thought…" aria-label="Write a comment" required>
          <button type="submit">Reply</button>
        </form>
      </section>
    </article>
  `;
}

async function loadPosts() {
  saveVisibleCommentDrafts();
  try {
    const { posts } = await request('/posts');
    postsById.clear();
    posts.forEach(post => postsById.set(post.id, post));

    $('#post-count').textContent = `${posts.length} ${posts.length === 1 ? 'STORY' : 'STORIES'}`;
    $('#feed').innerHTML = posts.length
      ? posts.map(postCard).join('')
      : `
        <div class="empty">
          <div class="empty-icon">s.</div>
          <h3>The page is still blank.</h3>
          <p>Start with a small thought. It might be someone’s favorite thing to read today.</p>
          <button type="button" class="button button-dark" id="empty-write">
            <span>Write the first story</span>
            <span class="arrow" aria-hidden="true">↗</span>
          </button>
        </div>
      `;
    restoreCommentDrafts();
  } catch (error) {
    $('#feed').innerHTML = `
      <div class="empty">
        <h3>Couldn’t load the stories.</h3>
        <p>${escapeHtml(error.message || 'Check that the server is running, then refresh this page.')}</p>
      </div>
    `;
  }
}

$('#login-open').addEventListener('click', () => {
  pendingWriteAfterAuth = false;
  pendingCommentFocusPostId = null;
  openAuth('login');
});

$('#signup-open').addEventListener('click', () => {
  pendingWriteAfterAuth = false;
  pendingCommentFocusPostId = null;
  openAuth('register');
});

$('#nav-write').addEventListener('click', () => openWriter());
$('#hero-write').addEventListener('click', () => openWriter());

$('#logout').addEventListener('click', async () => {
  try {
    await request('/logout', { method: 'POST', skipSessionReset: true });
  } catch {}
  clearSession();
  pendingWriteAfterAuth = false;
  pendingCommentFocusPostId = null;
  await loadPosts();
  toast('You’re logged out.');
});

$('#auth-switch').addEventListener('click', () => {
  openAuth(authMode === 'login' ? 'register' : 'login');
});

document.querySelectorAll('[data-close]').forEach(button => {
  button.addEventListener('click', () => {
    pendingWriteAfterAuth = false;
    pendingCommentFocusPostId = null;
    closeModals();
  });
});

document.querySelectorAll('.modal').forEach(modal => {
  modal.addEventListener('click', event => {
    if (event.target === modal) {
      pendingWriteAfterAuth = false;
      pendingCommentFocusPostId = null;
      closeModals();
    }
  });
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.querySelector('.modal:not(.hidden)')) {
    pendingWriteAfterAuth = false;
    pendingCommentFocusPostId = null;
    closeModals();
  }
});

$('#auth-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = $('#auth-submit');
  const formData = new FormData(form);

  const name = String(formData.get('name') || '').trim();
  const email = String(formData.get('email') || '').trim();
  const password = String(formData.get('password') || '');

  $('#auth-error').textContent = '';

  if (authMode === 'register' && !name) {
    $('#auth-error').textContent = 'Please add your name.';
    form.querySelector('[name=name]').focus();
    return;
  }
  if (!email) {
    $('#auth-error').textContent = 'Please enter your email address.';
    form.querySelector('[name=email]').focus();
    return;
  }
  if (authMode === 'register' && password.length < 6) {
    $('#auth-error').textContent = 'Use a password with at least 6 characters.';
    form.querySelector('[name=password]').focus();
    return;
  }

  submitButton.disabled = true;
  submitButton.textContent = authMode === 'login' ? 'Logging in…' : 'Creating account…';

  try {
    const payload = authMode === 'login' ? { email, password } : { name, email, password };
    const result = await request(authMode === 'login' ? '/login' : '/register', {
      method: 'POST',
      body: JSON.stringify(payload),
      skipSessionReset: true
    });

    token = result.token;
    localStorage.setItem(TOKEN_KEY, token);
    setUser(result.user);
    closeModals({ restoreFocus: false });
    await loadPosts();

    if (pendingWriteAfterAuth) {
      pendingWriteAfterAuth = false;
      openWriter();
      toast(authMode === 'login' ? 'Welcome back.' : 'Your account is ready.');
      return;
    }

    if (pendingCommentFocusPostId) {
      const targetPostId = pendingCommentFocusPostId;
      pendingCommentFocusPostId = null;
      const targetInput = document.querySelector(`.post-card[data-id="${CSS.escape(targetPostId)}"] .comment-form input[name=content]`);
      if (targetInput) {
        targetInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetInput.focus();
      }
      toast('You’re logged in. Press Reply to post your comment.');
      return;
    }

    toast(authMode === 'login' ? 'Welcome back.' : 'Your account is ready.');
  } catch (error) {
    $('#auth-error').textContent = error.message;
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = authMode === 'login' ? 'Log in' : 'Create my account';
  }
});

$('#post-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submitButton = $('#post-submit');
  const submitLabel = $('#post-submit-label');
  const formData = new FormData(form);

  const title = String(formData.get('title') || '').trim();
  const content = String(formData.get('content') || '').trim();

  $('#post-error').textContent = '';
  if (!title) {
    $('#post-error').textContent = 'Add a title for your story first.';
    form.querySelector('[name=title]').focus();
    return;
  }
  if (!content) {
    $('#post-error').textContent = 'Add some writing before publishing.';
    form.querySelector('[name=content]').focus();
    return;
  }

  const isEditing = Boolean(editingPostId);
  submitButton.disabled = true;
  submitLabel.textContent = isEditing ? 'Saving…' : 'Publishing…';

  try {
    await request(isEditing ? `/posts/${encodeURIComponent(editingPostId)}` : '/posts', {
      method: isEditing ? 'PUT' : 'POST',
      body: JSON.stringify({ title, content })
    });
    closeModals({ restoreFocus: false });
    await loadPosts();
    toast(isEditing ? 'Story updated.' : 'Your story is live.');
  } catch (error) {
    $('#post-error').textContent = error.message;
  } finally {
    submitButton.disabled = false;
    submitLabel.textContent = editingPostId ? 'Save changes' : 'Publish story';
  }
});

$('#confirm-delete').addEventListener('click', async () => {
  if (!deletingPostId) return;
  const postId = deletingPostId;
  const button = $('#confirm-delete');
  button.disabled = true;
  button.textContent = 'Deleting…';

  try {
    await request(`/posts/${encodeURIComponent(postId)}`, { method: 'DELETE' });
    commentDrafts.delete(postId);
    closeModals({ restoreFocus: false });
    await loadPosts();
    toast('Story deleted.');
  } catch (error) {
    closeModals();
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Delete story';
  }
});

$('#feed').addEventListener('click', event => {
  if (event.target.closest('#empty-write')) {
    return openWriter();
  }
  const card = event.target.closest('.post-card');
  if (!card) return;
  const postId = card.dataset.id;

  if (event.target.closest('.delete-post')) {
    openDeleteConfirm(postId);
    return;
  }
  if (event.target.closest('.edit-post')) {
    openWriter(postId);
  }
});

$('#feed').addEventListener('submit', async event => {
  if (!event.target.matches('.comment-form')) return;
  event.preventDefault();

  const form = event.target;
  const card = form.closest('.post-card');
  const postId = card.dataset.id;
  const input = form.querySelector('input[name=content]');
  const button = form.querySelector('button[type=submit]');
  const content = String(input.value || '').trim();

  if (!content) {
    input.value = '';
    input.focus();
    toast('Write a comment first.');
    return;
  }

  if (!currentUser) {
    commentDrafts.set(postId, content);
    pendingCommentFocusPostId = postId;
    return openAuth('login', 'Log in to post your comment.');
  }

  button.disabled = true;
  input.disabled = true;
  try {
    await request(`/posts/${encodeURIComponent(postId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content })
    });
    commentDrafts.delete(postId);
    input.value = '';
    await loadPosts();
    toast('Comment added.');
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    input.disabled = false;
  }
});

(async function init() {
  if (token) {
    try {
      const { user } = await request('/me', { skipSessionReset: true });
      setUser(user);
    } catch {
      clearSession();
    }
  } else {
    setUser(null);
  }
  await loadPosts();
})();

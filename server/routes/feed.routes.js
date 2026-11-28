const express = require('express');
const multer = require('multer');
const {
  getPosts,
  getPostById,
  canViewPost,
  createPost,
  updatePost,
  deletePost,
  togglePinPost,
  toggleLike,
  getComments,
  createComment,
  updateComment,
  deleteComment,
  createSurveyOption,
  getSurveyOptions,
  respondToSurvey,
  getSurveyResults,
  uploadImageToCloudinary,
  extractLinkPreview,
} = require('../controllers/feedControllers/feed.controller');
const authenticate = require('../middleware/verifyToken');
const authorize = require('../middleware/authorizeRole');
const uploadMemory = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const router = express.Router();
const allowedAudiences = new Set(['all', 'student', 'teacher', 'supervisor', 'coordinator']);

function validateAnnouncement(body = {}, defaultAudience = 'all') {
  const postType = body.postType || 'announcement';
  const audience = body.audience ?? defaultAudience;
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  const title = typeof body.title === 'string' ? body.title.trim() : undefined;
  if (postType !== 'announcement') return { error: 'Only announcement posts are supported here.' };
  if (!content) return { error: 'Announcement content is required.' };
  if (title?.length > 255) return { error: 'The title must be 255 characters or fewer.' };
  if (audience !== null && !allowedAudiences.has(audience)) return { error: 'Select a valid announcement audience.' };
  return { postType, audience, content, title };
}

router.use(authenticate);

router.get('/posts', getPosts);
router.get('/posts/:id', getPostById);

router.post('/posts', authorize('teacher', 'supervisor', 'coordinator'), uploadMemory.single('image'), async (req, res) => {
  try {
    let imageUrl = null;
    if (req.file) {
      const upload = await uploadImageToCloudinary(req.file.buffer, req.file.originalname);
      imageUrl = upload.secure_url;
    }
    const validation = validateAnnouncement(req.body);
    if (validation.error) return res.status(400).json({ error: validation.error });
    const postData = {
      ...req.body,
      ...validation,
      imageUrl,
    };
    if (postData.linkUrl && (!postData.linkTitle || !postData.linkDomain)) {
      const preview = extractLinkPreview(postData.linkUrl);
      postData.linkTitle = postData.linkTitle || preview.linkTitle;
      postData.linkDomain = postData.linkDomain || preview.linkDomain;
      postData.linkDescription = postData.linkDescription || preview.linkDescription;
      postData.linkThumbnail = postData.linkThumbnail || preview.linkThumbnail;
    }
    const post = await createPost(req.user.id, postData);
    if (req.body.postType === 'survey' && req.body.surveyOptions) {
      const options = JSON.parse(req.body.surveyOptions);
      for (let i = 0; i < options.length; i++) {
        await createSurveyOption(post.id, options[i], i);
      }
    }
    res.status(201).json({ post });
  } catch (err) {
    console.error('Create post error:', err);
    res.status(500).json({ error: 'Server error during post creation.' });
  }
});

router.put('/posts/:id', authorize('teacher', 'supervisor', 'coordinator'), uploadMemory.single('image'), async (req, res) => {
  try {
    let imageUrl = undefined;
    if (req.file) {
      const upload = await uploadImageToCloudinary(req.file.buffer, req.file.originalname);
      imageUrl = upload.secure_url;
    }
    const validation = validateAnnouncement(req.body, null);
    if (validation.error) return res.status(400).json({ error: validation.error });
    const postData = {
      ...req.body,
      ...validation,
      imageUrl,
    };
    if (postData.linkUrl && (!postData.linkTitle || !postData.linkDomain)) {
      const preview = extractLinkPreview(postData.linkUrl);
      postData.linkTitle = postData.linkTitle || preview.linkTitle;
      postData.linkDomain = postData.linkDomain || preview.linkDomain;
      postData.linkDescription = postData.linkDescription || preview.linkDescription;
      postData.linkThumbnail = postData.linkThumbnail || preview.linkThumbnail;
    }
    const post = await updatePost(req.params.id, req.user.id, postData);
    if (!post) return res.status(404).json({ error: 'Post not found or not authorized.' });
    res.json({ post });
  } catch (err) {
    console.error('Update post error:', err);
    res.status(500).json({ error: 'Server error during post update.' });
  }
});

router.delete('/posts/:id', authorize('teacher', 'supervisor', 'coordinator'), async (req, res) => {
  try {
    const post = await deletePost(req.params.id, req.user.id);
    if (!post) return res.status(404).json({ error: 'Post not found or not authorized.' });
    res.json({ message: 'Post deleted.' });
  } catch (err) {
    console.error('Delete post error:', err);
    res.status(500).json({ error: 'Server error during post deletion.' });
  }
});

router.post('/posts/:id/pin', authorize('teacher', 'supervisor', 'coordinator'), async (req, res) => {
  try {
    const post = await togglePinPost(req.params.id, req.user.id);
    if (!post) return res.status(404).json({ error: 'Post not found or not authorized.' });
    res.json({ post });
  } catch (err) {
    console.error('Pin post error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/posts/:id/like', canViewPost, async (req, res) => {
  try {
    const result = await toggleLike(req.params.id, req.user.id);
    res.json(result);
  } catch (err) {
    console.error('Like post error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.get('/posts/:id/comments', canViewPost, async (req, res) => {
  try {
    const comments = await getComments(req.params.id);
    res.json({ comments });
  } catch (err) {
    console.error('Get comments error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/posts/:id/comments', canViewPost, async (req, res) => {
  try {
    const { content, parentCommentId } = req.body || {};
    if (typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ error: 'Comment content is required.' });
    }
    const parent = parentCommentId == null ? null : Number(parentCommentId);
    if (parent !== null && (!Number.isInteger(parent) || parent <= 0 || parent > 2147483647)) {
      return res.status(400).json({ error: 'Invalid reply.' });
    }
    const comment = await createComment(req.params.id, req.user.id, content.trim(), parent);
    if (!comment) return res.status(404).json({ error: 'The comment being replied to was not found.' });
    res.status(201).json({ comment });
  } catch (err) {
    console.error('Create comment error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/posts/:id/comments/:commentId', canViewPost, async (req, res) => {
  try {
    const { content } = req.body || {};
    if (typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ error: 'Comment content is required.' });
    }
    const comment = await updateComment(req.params.commentId, req.user.id, content.trim(), req.params.id);
    if (!comment) return res.status(404).json({ error: 'Comment not found or not authorized.' });
    res.json({ comment });
  } catch (err) {
    console.error('Update comment error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.delete('/posts/:id/comments/:commentId', canViewPost, async (req, res) => {
  try {
    const comment = await deleteComment(req.params.commentId, req.user.id, req.params.id);
    if (!comment) return res.status(404).json({ error: 'Comment not found or not authorized.' });
    res.json({ message: 'Comment deleted.' });
  } catch (err) {
    console.error('Delete comment error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/posts/:id/survey/options', authorize('teacher', 'supervisor', 'coordinator'), canViewPost, async (req, res) => {
  try {
    const { optionText, optionOrder } = req.body;
    const option = await createSurveyOption(req.params.id, optionText, optionOrder || 0);
    res.status(201).json({ option });
  } catch (err) {
    console.error('Create survey option error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.get('/posts/:id/survey/options', canViewPost, async (req, res) => {
  try {
    const options = await getSurveyOptions(req.params.id);
    res.json({ options });
  } catch (err) {
    console.error('Get survey options error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.post('/posts/:id/survey/respond', canViewPost, async (req, res) => {
  try {
    const { optionId } = req.body;
    if (!optionId) {
      return res.status(400).json({ error: 'Option ID is required.' });
    }
    const result = await respondToSurvey(req.params.id, req.user.id, optionId);
    res.json(result);
  } catch (err) {
    console.error('Survey respond error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.get('/posts/:id/survey/results', authorize('teacher', 'supervisor', 'coordinator'), canViewPost, async (req, res) => {
  try {
    const results = await getSurveyResults(req.params.id);
    res.json({ results });
  } catch (err) {
    console.error('Get survey results error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;

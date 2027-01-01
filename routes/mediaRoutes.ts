import express from 'express';
import { requireIdParam } from '../utils/objectId';
const mediaController = require('../controllers/mediaController');
const authController = require('../controllers/authController');

const router = express.Router();

// Ids in the path must be ids (a 400 otherwise)
router.param('id', requireIdParam);

// The media library is for admins only
router.use(authController.protect);
router.use(authController.restrictTo('admin'));

router.route('/').get(mediaController.getAllMedia).post(mediaController.readUpload, mediaController.uploadMedia);

router.get('/tags', mediaController.getTags);

router.route('/:id').get(mediaController.getMedia).patch(mediaController.updateMedia).delete(mediaController.deleteMedia);

module.exports = router;

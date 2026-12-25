import express from 'express';
import { requireIdParam } from '../utils/objectId';
const imageController = require('../controllers/imageController');
const authController = require('./../controllers/authController');

const router = express.Router();

// Ids in the path must be ids (a 400 otherwise)
router.param('id', requireIdParam);

// Anyone can browse the media library; only admins upload, edit and delete
router
  .route('/')
  .get(imageController.getAllImages)
  .post(
    authController.protect,
    authController.restrictTo('admin'),
    imageController.uploadImageFile,
    imageController.uploadImage
  );

router
  .route('/:id')
  .get(imageController.getImage)
  .patch(authController.protect, authController.restrictTo('admin'), imageController.updateImage)
  .delete(authController.protect, authController.restrictTo('admin'), imageController.deleteImage);

module.exports = router;

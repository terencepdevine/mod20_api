import express from 'express';

const trackController = require('../controllers/trackController');
const authController = require('../controllers/authController');

// Mounted at /systems/:systemSlug/tracks
const router = express.Router({ mergeParams: true });

router
  .route('/')
  .get(trackController.getTracks)
  .post(authController.protect, authController.restrictTo('admin'), trackController.createTrack);

router
  .route('/:trackSlug')
  .get(trackController.getTrack)
  .patch(authController.protect, authController.restrictTo('admin'), trackController.updateTrack)
  .delete(authController.protect, authController.restrictTo('admin'), trackController.deleteTrack);

module.exports = router;

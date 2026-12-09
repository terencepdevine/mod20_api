const express = require('express');
const featureController = require('../controllers/featureController');
const authController = require('./../controllers/authController');

const router = express.Router({ mergeParams: true });

// All feature routes are nested under /systems/:systemSlug/roles/:roleSlug/features
router
  .route('/')
  .get(featureController.getFeaturesForRole)
  .post(authController.protect, authController.restrictTo('admin'), featureController.createFeature);

router
  .route('/:featureId')
  .get(featureController.getFeature)
  .patch(authController.protect, authController.restrictTo('admin'), featureController.updateFeature)
  .delete(authController.protect, authController.restrictTo('admin'), featureController.deleteFeature);

module.exports = router;

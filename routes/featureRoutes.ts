import express from 'express';
import { requireIdParam } from '../utils/objectId';

const featureController = require('../controllers/featureController');
const authController = require('../controllers/authController');

// Mounted at /systems/:systemSlug/roles/:sectionSlug/features,
// /systems/:systemSlug/roles/:sectionSlug/subroles/:subroleSlug/features,
// /systems/:systemSlug/feats/:featSlug/features and
// /systems/:systemSlug/backgrounds/:backgroundSlug/features
const router = express.Router({ mergeParams: true });

// Ids in the path must be ids (a 400 otherwise)
router.param('featureId', requireIdParam);

router
  .route('/')
  .get(featureController.getFeatures)
  .post(authController.protect, authController.restrictTo('admin'), featureController.createFeature);

// Before /:featureId, so "order" isn't read as a feature id
router
  .route('/order')
  .patch(authController.protect, authController.restrictTo('admin'), featureController.reorderFeatures);

router
  .route('/:featureId')
  .get(featureController.getFeature)
  .patch(authController.protect, authController.restrictTo('admin'), featureController.updateFeature)
  .delete(authController.protect, authController.restrictTo('admin'), featureController.deleteFeature);

module.exports = router;

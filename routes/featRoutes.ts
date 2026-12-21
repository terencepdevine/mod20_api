import express from 'express';

const featController = require('../controllers/featController');
const authController = require('../controllers/authController');
const featureRouter = require('./featureRoutes');

// Mounted at /systems/:systemSlug/feats
const router = express.Router({ mergeParams: true });

// A feat's features (uses, choices, grants): the same router as a role's
router.use('/:featSlug/features', featureRouter);

router
  .route('/')
  .get(featController.getAllFeats)
  .post(authController.protect, authController.restrictTo('admin'), featController.createFeat);

router
  .route('/:featSlug')
  .get(featController.getFeat)
  .patch(authController.protect, authController.restrictTo('admin'), featController.updateFeat)
  .delete(authController.protect, authController.restrictTo('admin'), featController.deleteFeat);

module.exports = router;

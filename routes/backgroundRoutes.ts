import express from 'express';

const backgroundController = require('../controllers/backgroundController');
const authController = require('../controllers/authController');
const featureRouter = require('./featureRoutes');

// Mounted at /systems/:systemSlug/backgrounds
const router = express.Router({ mergeParams: true });

// A background's special feature (2014 rules, homebrew): the same router as a role's
router.use('/:backgroundSlug/features', featureRouter);

router
  .route('/')
  .get(backgroundController.getAllBackgrounds)
  .post(authController.protect, authController.restrictTo('admin'), backgroundController.createBackground);

router
  .route('/:backgroundSlug')
  .get(backgroundController.getBackground)
  .patch(authController.protect, authController.restrictTo('admin'), backgroundController.updateBackground)
  .delete(authController.protect, authController.restrictTo('admin'), backgroundController.deleteBackground);

module.exports = router;

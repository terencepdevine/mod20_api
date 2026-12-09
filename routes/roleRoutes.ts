import express from 'express';

const roleController = require('../controllers/roleController');
const authController = require('../controllers/authController');
const featureRouter = require('./featureRoutes');

// Mounted at /systems/:systemSlug/roles
const router = express.Router({ mergeParams: true });

// Nest feature routes under roles
router.use('/:sectionSlug/features', featureRouter);

router
  .route('/')
  .get(roleController.getAllRoles)
  .post(authController.protect, authController.restrictTo('admin'), roleController.createRole);

router
  .route('/:sectionSlug')
  .get(roleController.getRole)
  .patch(authController.protect, authController.restrictTo('admin'), roleController.updateRole)
  .delete(authController.protect, authController.restrictTo('admin'), roleController.deleteRole);

module.exports = router;

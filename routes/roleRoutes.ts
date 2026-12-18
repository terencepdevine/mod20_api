import express from 'express';

const roleController = require('../controllers/roleController');
const authController = require('../controllers/authController');
const featureRouter = require('./featureRoutes');
const subroleRouter = require('./subroleRoutes');

// Mounted at /systems/:systemSlug/roles
const router = express.Router({ mergeParams: true });

// Nest feature and subrole routes under roles
router.use('/:sectionSlug/features', featureRouter);
router.use('/:sectionSlug/subroles', subroleRouter);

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

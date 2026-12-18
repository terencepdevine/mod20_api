import express from 'express';

const subroleController = require('../controllers/subroleController');
const authController = require('../controllers/authController');
const featureRouter = require('./featureRoutes');

// Mounted at /systems/:systemSlug/roles/:sectionSlug/subroles
const router = express.Router({ mergeParams: true });

// A subrole's features: the same router as a role's
router.use('/:subroleSlug/features', featureRouter);

router
  .route('/')
  .get(subroleController.getSubroles)
  .post(authController.protect, authController.restrictTo('admin'), subroleController.createSubrole);

router
  .route('/:subroleSlug')
  .get(subroleController.getSubrole)
  .patch(authController.protect, authController.restrictTo('admin'), subroleController.updateSubrole)
  .delete(authController.protect, authController.restrictTo('admin'), subroleController.deleteSubrole);

module.exports = router;

import express from 'express';

const powerController = require('../controllers/powerController');
const authController = require('../controllers/authController');

// Mounted at /systems/:systemSlug/powers
const router = express.Router({ mergeParams: true });

router
  .route('/')
  .get(powerController.getAllPowers)
  .post(authController.protect, authController.restrictTo('admin'), powerController.createPower);

router
  .route('/:powerSlug')
  .get(powerController.getPower)
  .patch(authController.protect, authController.restrictTo('admin'), powerController.updatePower)
  .delete(authController.protect, authController.restrictTo('admin'), powerController.deletePower);

module.exports = router;

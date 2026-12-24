import express from 'express';

const powerSystemController = require('../controllers/powerSystemController');
const authController = require('../controllers/authController');

// Mounted at /systems/:systemSlug/power-systems
const router = express.Router({ mergeParams: true });

router
  .route('/')
  .get(powerSystemController.getAllPowerSystems)
  .post(authController.protect, authController.restrictTo('admin'), powerSystemController.createPowerSystem);

router
  .route('/:powerSystemSlug')
  .get(powerSystemController.getPowerSystem)
  .patch(authController.protect, authController.restrictTo('admin'), powerSystemController.updatePowerSystem)
  .delete(authController.protect, authController.restrictTo('admin'), powerSystemController.deletePowerSystem);

module.exports = router;

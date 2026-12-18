import express from 'express';

const equipmentController = require('../controllers/equipmentController');
const authController = require('../controllers/authController');

// Mounted at /systems/:systemSlug/equipment
const router = express.Router({ mergeParams: true });

router
  .route('/')
  .get(equipmentController.getAllEquipment)
  .post(authController.protect, authController.restrictTo('admin'), equipmentController.createEquipment);

router
  .route('/:equipmentSlug')
  .get(equipmentController.getEquipment)
  .patch(authController.protect, authController.restrictTo('admin'), equipmentController.updateEquipment)
  .delete(authController.protect, authController.restrictTo('admin'), equipmentController.deleteEquipment);

module.exports = router;

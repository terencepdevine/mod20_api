import express from 'express';

const raceController = require('../controllers/raceController');
const authController = require('../controllers/authController');

// Mounted at /systems/:systemSlug/races
const router = express.Router({ mergeParams: true });

router
  .route('/')
  .get(raceController.getAllRaces)
  .post(authController.protect, authController.restrictTo('admin'), raceController.createRace);

router
  .route('/:sectionSlug')
  .get(raceController.getRace)
  .patch(authController.protect, authController.restrictTo('admin'), raceController.updateRace)
  .delete(authController.protect, authController.restrictTo('admin'), raceController.deleteRace);

module.exports = router;

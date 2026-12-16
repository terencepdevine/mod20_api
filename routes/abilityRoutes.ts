import express from 'express';

const abilityController = require('../controllers/abilityController');
const authController = require('../controllers/authController');

// Mounted at /systems/:systemSlug/abilities. The list is saved whole, like system lists.
const router = express.Router({ mergeParams: true });

router
  .route('/')
  .get(abilityController.getAbilities)
  .put(authController.protect, authController.restrictTo('admin'), abilityController.saveAbilities);

module.exports = router;

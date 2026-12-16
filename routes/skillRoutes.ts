import express from 'express';

const skillController = require('../controllers/skillController');
const authController = require('../controllers/authController');

// Mounted at /systems/:systemSlug/skills. The list is saved whole, like system lists.
const router = express.Router({ mergeParams: true });

router
  .route('/')
  .get(skillController.getSkills)
  .put(authController.protect, authController.restrictTo('admin'), skillController.saveSkills);

module.exports = router;

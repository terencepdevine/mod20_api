import express from 'express';
const languageController = require('../controllers/languageController');
const authController = require('./../controllers/authController');

const router = express.Router({ mergeParams: true });

router
  .route('/')
  .get(languageController.getAllLanguages)
  .post(authController.protect, authController.restrictTo('admin'), languageController.createLanguage);

router
  .route('/:sectionSlug')
  .get(languageController.getLanguage)
  .patch(authController.protect, authController.restrictTo('admin'), languageController.updateLanguage)
  .delete(authController.protect, authController.restrictTo('admin'), languageController.deleteLanguage);

module.exports = router;

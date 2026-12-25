import express from 'express';

const systemListController = require('../controllers/systemListController');
const authController = require('../controllers/authController');

// Mounted at /systems/:systemSlug/lists
const router = express.Router({ mergeParams: true });

// Several kinds at once: ?kinds=sizes,conditions (every kind without it)
router.get('/', systemListController.getSystemLists);

router
  .route('/:kind')
  .get(systemListController.getSystemList)
  .put(authController.protect, authController.restrictTo('admin'), systemListController.saveSystemList);

module.exports = router;

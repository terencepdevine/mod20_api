import express from 'express';

const systemController = require('../controllers/systemController');
const roleRouter = require('./roleRoutes');
const raceRouter = require('./raceRoutes');
const systemListRouter = require('./systemListRoutes');
const traitRouter = require('./traitRoutes');
const languageRouter = require('./languageRoutes');
const abilityRouter = require('./abilityRoutes');
const skillRouter = require('./skillRoutes');
const trackRouter = require('./trackRoutes');
const equipmentRouter = require('./equipmentRoutes');
const featRouter = require('./featRoutes');
const backgroundRouter = require('./backgroundRoutes');
const powerSystemRouter = require('./powerSystemRoutes');
const powerRouter = require('./powerRoutes');
const authController = require('../controllers/authController');

const router = express.Router();

router
  .route('/:systemSlug/navigation')
  .get(systemController.getSystemNavigation);
router.route('/:systemSlug/character').get(systemController.getSystemCharacter);

router
  .route('/:systemSlug/introduction')
  .get(systemController.getSystemIntroduction);

router
  .route('/')
  .get(systemController.getAllSystems)
  .post(authController.protect, authController.restrictTo('admin'), systemController.createSystem);

router
  .route('/:systemSlug')
  .get(systemController.getSystem)
  .patch(authController.protect, authController.restrictTo('admin'), systemController.updateSystem)
  .delete(authController.protect, authController.restrictTo('admin'), systemController.deleteSystem);

router.use('/:systemSlug/roles', roleRouter);
router.use('/:systemSlug/races', raceRouter);
router.use('/:systemSlug/lists', systemListRouter);
router.use('/:systemSlug/traits', traitRouter);
router.use('/:systemSlug/languages', languageRouter);
router.use('/:systemSlug/abilities', abilityRouter);
router.use('/:systemSlug/skills', skillRouter);
router.use('/:systemSlug/tracks', trackRouter);
router.use('/:systemSlug/equipment', equipmentRouter);
router.use('/:systemSlug/feats', featRouter);
router.use('/:systemSlug/backgrounds', backgroundRouter);
router.use('/:systemSlug/power-systems', powerSystemRouter);
router.use('/:systemSlug/powers', powerRouter);

module.exports = router;

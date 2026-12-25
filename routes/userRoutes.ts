import express from 'express';
import { requireIdParam } from '../utils/objectId';
import { forgotPasswordLimit, loginLimit, signupLimit } from '../utils/authLimits';
const userController = require('./../controllers/userController');
const authController = require('./../controllers/authController');

const router = express.Router();

// Ids in the path must be ids (a 400 otherwise)
router.param('id', requireIdParam);

// Per email address, on top of app.ts's per-IP limit on failed attempts
router.post('/signup', signupLimit, authController.signup);
router.post('/login', loginLimit, authController.login);
router.post('/forgotPassword', forgotPasswordLimit, authController.forgotPassword);
router.patch('/resetPassword/:token', authController.resetPassword);

// Protect all routes after this middleware
router.use(authController.protect);

router.patch('/updateMyPassword', authController.updatePassword);
router.get('/me', userController.getMe, userController.getUser);
router.patch('/updateMe', userController.updateMe);
router.delete('/deleteMe', userController.deleteMe);

router.use(authController.restrictTo('admin'));

router
  .route('/')
  .get(userController.getAllUsers)
  .post(userController.createUser);

router
  .route('/:id')
  .get(userController.getUser)
  .patch(userController.updateUser)
  .delete(userController.deleteUser);

module.exports = router;

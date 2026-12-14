const express = require('express');
const router = express.Router();
const { authenticateUser } = require('../services/userService');

router.post('/login', (req, res) => {
  const { username, password } = req.body;
  const result = authenticateUser(username, password);
  if (result.success) {
    res.status(200).json({ token: result.token });
  } else {
    res.status(401).json({ error: 'Authentication failed' });
  }
});

module.exports = router;

const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

// TODO: add app.use(express.json()) so req.body is populated for the auth routes below.
app.use('/api/auth', require('./api/auth'));

app.get('/', (req, res) => {
  res.send('// GENESIS AGENT: Baseline application is operational. //');
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

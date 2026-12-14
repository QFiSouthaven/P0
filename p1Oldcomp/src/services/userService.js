// Mock user service for demonstration.
const users = [{ username: 'admin', password: 'password123' }];

function authenticateUser(username, password) {
  const user = users.find(u => u.username === username && u.password === password);
  if (user) {
    // In a real application, generate a JWT.
    return { success: true, token: 'mock-jwt-token' };
  }
  return { success: false };
}

module.exports = { authenticateUser };

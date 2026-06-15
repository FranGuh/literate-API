// __tests__/helpers/setup.js
// Centralized mock setup for all test files.
// Import this in each test file to activate mocks and configure defaults.
//
// Usage in test file:
//   const { db, storage, jwt, bcrypt } = require('../helpers/setup');
//
// Then in beforeEach:
//   db.query.mockResolvedValue({ rows: [myRow], rowCount: 1 });

const db = require('../../config/db');
const { getStorage } = require('../../config/storage');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

// --- Default DB mock implementations ---
db.query.mockResolvedValue({ rows: [], rowCount: 0 });
db.queryWithAudit.mockResolvedValue({ rows: [], rowCount: 0 });
db.getClient.mockResolvedValue({
  query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
  release: jest.fn(),
});
db.pool = db.pool || { end: jest.fn() };

// --- Default storage mock ---
const storage = {
  store: jest.fn().mockResolvedValue('/uploads/test.webp'),
  delete: jest.fn().mockResolvedValue(undefined),
  getUrl: jest.fn().mockReturnValue('/uploads/test.webp'),
};
getStorage.mockReturnValue(storage);

// --- Default JWT mock ---
jwt.verify.mockReturnValue({ usuario: { id: 1 } });
jwt.sign.mockImplementation((_payload, _secret, _options, cb) => {
  if (cb) cb(null, 'mock-jwt-token');
  return 'mock-jwt-token';
});

// --- Default bcrypt mock ---
bcrypt.genSalt.mockResolvedValue('mocksalt');
bcrypt.hash.mockResolvedValue('mockhash');
bcrypt.compare.mockResolvedValue(true);

module.exports = { db, storage, jwt, bcrypt };

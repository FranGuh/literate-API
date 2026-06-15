// config/storage.js
// Thin re-export so controllers can import from the config/ directory.
const { getStorage } = require('../storage/storageFactory');

module.exports = { getStorage };

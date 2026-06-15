// storage/storageFactory.js
// Singleton factory for the storage backend.
// Returns the active storage instance (currently LocalStorage).

const LocalStorage = require('./LocalStorage');

let instance = null;

function getStorage() {
  if (!instance) {
    instance = new LocalStorage();
  }
  return instance;
}

module.exports = { getStorage };

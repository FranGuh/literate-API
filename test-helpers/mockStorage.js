// __tests__/helpers/mockStorage.js
// Mock storage functions with sensible defaults.
// Used via jest.mock of config/storage → getStorage returns this object.

const store = jest.fn();
const del = jest.fn(); // "delete" is a reserved word
const getUrl = jest.fn();

store.mockResolvedValue('/uploads/test.webp');
del.mockResolvedValue(undefined);
getUrl.mockReturnValue('/uploads/test.webp');

function resetAll() {
  store.mockReset();
  del.mockReset();
  getUrl.mockReset();

  store.mockResolvedValue('/uploads/test.webp');
  del.mockResolvedValue(undefined);
  getUrl.mockReturnValue('/uploads/test.webp');
}

module.exports = { store, delete: del, getUrl, resetAll };

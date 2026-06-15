// storage/Store.js
// Abstract interface for file storage backends.
// All storage implementations MUST fulfill this contract.
//
// Methods:
//   store(buffer, path) → url    — Persist a buffer to the given path, return public URL
//   delete(path) → void          — Remove a file at the given path
//   getUrl(path) → string        — Return the public URL for the given path

class Store {
  async store(_buffer, _path) {
    throw new Error('Not implemented: store(buffer, path)');
  }

  async delete(_path) {
    throw new Error('Not implemented: delete(path)');
  }

  getUrl(_path) {
    throw new Error('Not implemented: getUrl(path)');
  }
}

module.exports = Store;

// config/upload.js
const multer = require('multer');
const { ValidationError } = require('../src/errors/AppError');

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        // Oversized files raise a MulterError(LIMIT_FILE_SIZE) which errorHandler
        // maps to 413.
        fileSize: 10 * 1024 * 1024
    },
    // Filtro
    fileFilter: function (req, file, cb) {
        const filetypes = /jpeg|jpg|png|gif|webp/;
        const mimetype = filetypes.test(file.mimetype);
        const extname = filetypes.test(file.originalname.toLocaleLowerCase());

        if (mimetype && extname) {
            return cb(null, true);
        }
        // Pass an operational ValidationError (not a raw Error) so errorHandler
        // returns a clean 400 instead of an unhandled 500.
        cb(new ValidationError('Only image files are allowed (jpeg, jpg, png, gif, webp).'));
    }
});

module.exports = upload;

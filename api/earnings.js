const earningsHandler = require("../lib/api-handlers/earnings");

module.exports = async (req, res) => {
  return earningsHandler(req, res);
};

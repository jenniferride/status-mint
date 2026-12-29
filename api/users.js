
const usersHandler = require("../lib/api-handlers/users");

module.exports = async (req, res) => {
  return usersHandler(req, res);
};

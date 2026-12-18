const adminSettingsHandler = require("../lib/api-handlers/admin-settings");

module.exports = async (req, res) => {
  return adminSettingsHandler(req, res);
};

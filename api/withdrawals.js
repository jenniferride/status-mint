const withdrawalsHandler = require("../lib/api-handlers/withdrawals");

module.exports = async (req, res) => {
  return withdrawalsHandler(req, res);
};

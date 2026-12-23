
module.exports = (req, res) => {
  res.status(200).json({
    success: true,
    message: "BachsFor First API is running",
    gateway: "Bachs.io"
  });
};

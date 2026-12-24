const axios = require("axios");

async function fetchRiderByZwiftId(zwiftId) {
  try {
    const response = await axios.get(`https://www.dzrracingseries.com/api/zr/rider/${zwiftId}`);
    return response.data;
  } catch (error) {
    if (error.response?.status === 404 && error.response.data?.error === "Rider not found") {
      return null;
    }
    throw error;
  }
}

module.exports = { fetchRiderByZwiftId };

// utils/notification.js
const Notification = require("../modules/notification");

async function sendInAppNotification(userId, notificationData) {
  try {
    await Notification.create({
      userId,
      type: notificationData.type,
      title: notificationData.title,
      message: notificationData.message,
      data: notificationData.data
    });
    console.log(`Notification sent to user ${userId}`);
  } catch (error) {
    console.error("Notification error:", error);
  }
}

module.exports = { sendInAppNotification };
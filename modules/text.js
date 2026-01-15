const express = require("express");
const router = express.Router();
const User = require("../modules/User");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const OTP = require("../modules/OTP");
const { sendOTPEmail } = require("./emailService");
const authMiddleware = require('./authentication');
const multer = require("multer");
const cloudinary = require("cloudinary").v2;
const { CloudinaryStorage } = require("multer-storage-cloudinary");

// Configure Cloudinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

// Configure Cloudinary storage for multer
const storage = new CloudinaryStorage({
  cloudinary: cloudinary,
  params: {
    folder: "user_profiles",
    allowed_formats: ["jpg", "jpeg", "png", "gif"],
    transformation: [{ width: 500, height: 500, crop: "limit" }],
    public_id: (req, file) => {
      const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1E9);
      return "profile-" + req.user.userId + "-" + uniqueSuffix;
    }
  }
});

const upload = multer({
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png|gif/;
    const mimetype = allowedTypes.test(file.mimetype);
    
    if (mimetype) {
      return cb(null, true);
    } else {
      cb(new Error("Only image files are allowed!"));
    }
  }
});

const TokenBlacklist = require("../modules/TokenBlacklist");





router.put("/api/auth/updateprofile", authMiddleware, upload.single("profile"), async (req, res) => {
  try {
    // Fields that cannot be updated
    const disallowedFields = ["email", "password", "totalPoints", "joinedAt", "lastRewardAt", "createdAt","phone"];
    const attemptedFields = Object.keys(req.body);
    const hasDisallowed = attemptedFields.some(field => disallowedFields.includes(field));

    if (hasDisallowed) {
      return res.status(400).json({ 
        status: false,
        message: "Cannot update restricted fields (email, password, etc.)" 
      });
    }

    // Get current user to check for existing profile image
    const currentUser = await User.findById(req.user.userId);
    if (!currentUser) {
      return res.status(404).json({ 
        status: false,
        message: "User not found" 
      });
    }

    
    const allowedUpdates = ["name",  "notificationStatus"];
    const updates = {};

    for (const field of allowedUpdates) {
      if (req.body[field] !== undefined) {
        updates[field] = req.body[field];
      }
    }

    // Handle profile image upload
    if (req.file) {
      // Delete old image from Cloudinary if exists
      if (currentUser.profile && currentUser.profile.public_id) {
        try {
          await cloudinary.uploader.destroy(currentUser.profile.public_id);
        } catch (error) {
          console.error("Error deleting old image:", error);
        }
      }

      // Save new image details
      updates.profile = {
        url: req.file.path,
        public_id: req.file.filename
      };
    }

    // Update user
    const updatedUser = await User.findByIdAndUpdate(
      req.user.userId,
      { $set: updates },
      { new: true, runValidators: true }
    ).select("-password");

    res.status(200).json({ 
      status: true,
      message: "Profile updated successfully", 
      user: updatedUser 
    });
  } catch (err) {
    res.status(500).json({ 
      status: false,
      message: "Server error", 
      details: err.message 
    });
  }
});

// Delete profile image
router.delete("/api/auth/delete-profile-image", authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({ 
        status: false,
        message: "User not found" 
      });
    }

    // Delete image from Cloudinary
    if (user.profile && user.profile.public_id) {
      try {
        await cloudinary.uploader.destroy(user.profile.public_id);
      } catch (error) {
        console.error("Error deleting image:", error);
      }
    }

    // Remove profile image from database
    user.profile = { url: "", public_id: "" };
    await user.save();

    const userData = user.toObject();
    delete userData.password;

    res.status(200).json({
      status: true,
      message: "Profile image deleted successfully",
      user: userData
    });
  } catch (error) {
    res.status(500).json({
      status: false,
      message: "Server error",
      details: error.message
    });
  }
});

// Logout
router.post('/api/auth/logout', authMiddleware, async (req, res) => {
  try {
    await TokenBlacklist.create({ token: req.token });

    res.status(200).json({
      status: true,
      message: "Logout successful"
    });
  } catch (error) {
    console.error("Logout error:", error);
    res.status(500).json({
      status: false,
      message: "Logout failed"
    });
  }
});

// Delete account
router.delete('/api/auth/delete-account', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.userId; 

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        status: false,
        message: "User not found"
      });
    }

    // Delete profile image from Cloudinary before deleting account
    if (user.profile && user.profile.public_id) {
      try {
        await cloudinary.uploader.destroy(user.profile.public_id);
      } catch (error) {
        console.error("Error deleting profile image:", error);
      }
    }

    await User.findByIdAndDelete(userId);

    res.status(200).json({
      status: true,
      message: "Account deleted successfully"
    });
  } catch (error) {
    console.error("Delete account error:", error);
    res.status(500).json({
      status: false,
      message: "Something went wrong"
    });
  }
});

// Get all users
router.get("/api/users", authMiddleware, async (req, res) => {
  try {
    const users = await User.find({}, "name _id");
    res.status(200).json({
      status: true,
      users: users
    });
  } catch (error) {
    res.status(500).json({ 
      status: false,
      message: "Server error" 
    });
  }
});

// Register
router.post('/api/register', async (req, res) => {
  try {
    const { name, email, phone, password } = req.body;
    
    const exituser = await User.findOne({ email });
    if (exituser) {
      return res.status(400).json({ 
        status: false,
        message: "User already exists with this email" 
      });
    }
    
    const phonenum = await User.findOne({ phone });
    if (phonenum) {
      return res.status(400).json({ 
        status: false,
        message: "User already exists with this phone number" 
      });
    }
       
    const hashedPassword = await bcrypt.hash(password, 10);
    const newuser = new User({
      name,
      email,
      phone,
      password: hashedPassword
    });

    const saveduser = await newuser.save();
    const token = jwt.sign(
      { userId: saveduser._id },
      "manishkumartokendata",
      { expiresIn: "7d" }
    );
    
    const userData = saveduser.toObject();
    delete userData.password;

    res.status(201).json({
      status: true,
      message: 'User registration successful',
      user: userData,
      token,
    });

  } catch (error) {
    res.status(500).json({ 
      status: false,
      message: "Server error" 
    });
  }
});

// Login
router.post('/api/login', async (req, res) => {
  try {
    const { email, phone, password } = req.body;
   
    if (!email && !phone) {
      return res.status(400).json({ 
        status: false,
        message: "Please provide email or phone" 
      });
    }

    const exituser = await User.findOne({
      $or: [
        { email: email || null },
        { phone: phone || null }
      ]
    });
    
    if (!exituser) {
      return res.status(400).json({ 
        status: false,
        message: "User does not exist" 
      });
    }

    const isMatch = await bcrypt.compare(password, exituser.password);
    if (!isMatch) {
      return res.status(400).json({ 
        status: false,
        message: "Invalid credentials" 
      });
    }      
    
    const token = jwt.sign(
      { userId: exituser._id },
      "manishkumartokendata",
      { expiresIn: "7d" }
    );

    const userData = exituser.toObject();
    delete userData.password;

    res.status(200).json({
      status: true,
      message: 'User login successful',
      user: userData,
      token
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ 
      status: false,
      message: "Server error" 
    });   
  }
});

module.exports = router;
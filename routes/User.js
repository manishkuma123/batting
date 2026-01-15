const express = require("express")
const router = express.Router();
const User = require("../modules/User");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const OTP = require("../modules/OTP");
const Notification = require("../modules/notification");
const InviteLink = require("../modules/InviteLink");
const { sendOTPEmail } = require("./emailService");
const authMiddleware = require('./authentication')
const TokenBlacklist = require("../modules/TokenBlacklist");
const multer = require("multer");
const Pool = require("../modules/pool");
const cloudinary = require("cloudinary").v2;
const { CloudinaryStorage } = require("multer-storage-cloudinary");

cloudinary.config({
  
    cloud_name: "di1bf8n5p",
  api_key: "756854938742942",
  api_secret: "uzBfUbHaIJ_7MVosR-N695UajT0"
});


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
  limits: { fileSize: 5 * 1024 * 1024 },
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


router.put(
  "/api/auth/updateprofile",
  authMiddleware,
  upload.single("profile"), 
  async (req, res) => {
    try {
      const userId = req.user.id || req.user._id;

      const updatedUser = await User.findByIdAndUpdate(
        userId,
        {
          name: req.body.name,
          ...(req.file && {
            profile:  req.file.path,
              // public_id: req.file.filename || req.file.public_id
            
          })
        },
        { new: true }
      );

      if (!updatedUser) {
        return res.status(404).json({ status: false, message: "User not found" });
      }

      res.status(200).json({
        status: true,
        message: "Profile updated",
        data: updatedUser
      });

    } catch (err) {
      res.status(500).json({ status: false, message: err.message });
    }
  }
);
router.delete('/api/auth/delete-account', authMiddleware, async (req, res) => {
  try {
    const userId = req.user._id;

    // ==== FIND USER ====
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        status: "fail",
        message: "User not found"
      });
    }

    let totalPointsRefunded = 0;

    // ==== 1. POOLS CREATED BY USER ====
    const createdPools = await Pool.find({ createdBy: userId });

    for (const pool of createdPools) {
      const points = Number(pool.pointsToJoin) || 0;

      for (const participant of pool.participants) {
        if (
          participant.userId &&
          participant.status === "accepted" &&
          participant.userId.toString() !== userId.toString() &&
          points > 0
        ) {
          await User.findByIdAndUpdate(participant.userId, {
            $inc: { totalPoints: points }
          });

          // Notify participant
          try {
            await sendInAppNotification(participant.userId, {
              type: "pool_deleted",
              title: "Pool Deleted",
              message: `The pool "${pool.poolName}" was deleted. ${points} points refunded.`,
              data: {
                poolId: pool._id,
                pointsRefunded: points
              }
            });
          } catch (_) {}
        }
      }

      await InviteLink.deleteMany({ poolId: pool._id });
    }

    // Delete pools created by user
    await Pool.deleteMany({ createdBy: userId });

    // ==== 2. POOLS WHERE USER IS A PARTICIPANT ====
    const participatingPools = await Pool.find({
      "participants.userId": userId,
      createdBy: { $ne: userId }
    });

    for (const pool of participatingPools) {
      const participant = pool.participants.find(
        p => p.userId && p.userId.toString() === userId.toString()
      );

      const points = Number(pool.pointsToJoin) || 0;

      if (participant && participant.status === "accepted" && points > 0) {
        totalPointsRefunded += points;

        try {
          await sendInAppNotification(pool.createdBy, {
            type: "participant_left",
            title: "Participant Left",
            message: `${user.name} left "${pool.poolName}" due to account deletion.`,
            data: {
              poolId: pool._id,
              userId
            }
          });
        } catch (_) {}
      }

      // ✅ SAFE UPDATE — NO VALIDATION
      await Pool.updateOne(
        { _id: pool._id },
        {
          $pull: {
            participants: { userId },
            leaderboard: { userId }
          }
        }
      );
    }

    // Refund total points to deleted user
    if (totalPointsRefunded > 0) {
      await User.findByIdAndUpdate(userId, {
        $inc: { totalPoints: totalPointsRefunded }
      });
    }

    // ==== 3. DELETE USER NOTIFICATIONS ====
    await Notification.deleteMany({ userId });

    // ==== 4. DELETE INVITE LINKS ====
    await InviteLink.deleteMany({ inviterId: userId });

    // ==== 5. DELETE USER ====
    await User.findByIdAndDelete(userId);

    return res.status(200).json({
      status: "success",
      message: "Account deleted successfully",
      data: {
        poolsDeleted: createdPools.length,
        poolsLeft: participatingPools.length,
        pointsRefundedToYou: totalPointsRefunded
      }
    });

  } catch (error) {
    console.error("Delete account error:", error);
    return res.status(500).json({
      status: "fail",
      message: "Something went wrong while deleting your account",
      error: error.message
    });
  }
});

// router.delete('/delete-account', authMiddleware, async (req, res) => {
//   try {
//     const userId = req.user._id;

//     // Find user
//     const user = await User.findById(userId);
//     if (!user) {
//       return res.status(404).json({
//         status: "fail",
//         message: "User not found"
//       });
//     }

//     // Initialize totalPoints if undefined
//     if (typeof user.totalPoints !== 'number') {
//       user.totalPoints = 0;
//     }

//     let totalPointsRefunded = 0;

//     // ==== 1. HANDLE POOLS CREATED BY USER ====
//     const createdPools = await Pool.find({ createdBy: userId });

//     for (const pool of createdPools) {
//       // Refund points to all accepted participants (except the creator)
//       for (const participant of pool.participants) {
//         if (participant.userId && 
//             participant.status === "accepted" && 
//             participant.userId.toString() !== userId.toString()) {
          
//           // Refund entry fee
//           const refundAmount = pool.pointsToJoin || 0;
//           if (refundAmount > 0) {
//             await User.findByIdAndUpdate(participant.userId, {
//               $inc: { totalPoints: refundAmount }
//             });
//           }

//           // Notify participant about pool deletion
//           try {
//             await sendInAppNotification(participant.userId, {
//               type: "pool_deleted",
//               title: "Pool Deleted",
//               message: `The pool "${pool.poolName}" has been deleted by the creator. Your ${refundAmount} points have been refunded.`,
//               data: {
//                 poolId: pool._id,
//                 poolName: pool.poolName,
//                 pointsRefunded: refundAmount
//               }
//             });
//           } catch (notifError) {
//             console.log("Notification error (non-critical):", notifError.message);
//           }
//         }
//       }

//       // Delete associated invite links
//       try {
//         await InviteLink.deleteMany({ poolId: pool._id });
//       } catch (inviteError) {
//         console.log("InviteLink deletion skipped:", inviteError.message);
//       }
//     }

//     // Delete all pools created by user
//     await Pool.deleteMany({ createdBy: userId });

//     // ==== 2. HANDLE POOLS WHERE USER IS A PARTICIPANT ====
//     const participatingPools = await Pool.find({
//       "participants.userId": userId,
//       createdBy: { $ne: userId }
//     });

//     for (const pool of participatingPools) {
//       const participant = pool.participants.find(
//         p => p.userId && p.userId.toString() === userId.toString()
//       );

//       // Refund points if user was an accepted participant
//       if (participant && participant.status === "accepted") {
//         const refundAmount = pool.pointsToJoin || 0;
//         if (refundAmount > 0) {
//           totalPointsRefunded += refundAmount;
//         }

//         // Notify pool creator about participant leaving
//         try {
//           await sendInAppNotification(pool.createdBy, {
//             type: "participant_left",
//             title: "Participant Left Pool",
//             message: `${user.name} has left the pool "${pool.poolName}" due to account deletion.`,
//             data: {
//               poolId: pool._id,
//               poolName: pool.poolName,
//               userId: userId
//             }
//           });
//         } catch (notifError) {
//           console.log("Notification error (non-critical):", notifError.message);
//         }
//       }

//       // Remove user from participants array
//       pool.participants = pool.participants.filter(
//         p => !p.userId || p.userId.toString() !== userId.toString()
//       );

//       // Remove from leaderboard if present
//       pool.leaderboard = pool.leaderboard.filter(
//         l => !l.userId || l.userId.toString() !== userId.toString()
//       );

//       await pool.save();
//     }

//     // ==== 3. DELETE USER NOTIFICATIONS ====
//     await Notification.deleteMany({ userId: userId });

//     // ==== 4. DELETE INVITE LINKS CREATED BY USER ====
//     try {
//       await InviteLink.deleteMany({ inviterId: userId });
//     } catch (inviteError) {
//       console.log("InviteLink deletion skipped:", inviteError.message);
//     }

//     // ==== 5. FINALLY DELETE USER ====
//     await User.findByIdAndDelete(userId);

//     res.status(200).json({
//       status: "success",
//       message: "Account deleted successfully. All your pools and data have been removed.",
//       data: {
//         poolsDeleted: createdPools.length,
//         poolsLeft: participatingPools.length,
//         pointsRefundedToYou: totalPointsRefunded
//       }
//     });

//   } catch (error) {
//     console.error("Delete account error:", error);
//     res.status(500).json({
//       status: "fail",
//       message: "Something went wrong while deleting your account",
//       error: error.message
//     });
//   }
// });
// router.delete('/delete-account', authMiddleware, async (req, res) => {
//   try {
//     const userId = req.user._id;

//     // Find user
//     const user = await User.findById(userId);
//     if (!user) {
//       return res.status(404).json({
//         status: "fail",
//         message: "User not found"
//       });
//     }

//     // Initialize totalPoints if undefined
//     if (typeof user.totalPoints !== 'number') {
//       user.totalPoints = 0;
//     }

//     // ==== 1. HANDLE POOLS CREATED BY USER ====
//     const createdPools = await Pool.find({ createdBy: userId });

//     for (const pool of createdPools) {
//       // Refund points to all accepted participants (except the creator)
//       for (const participant of pool.participants) {
//         if (participant.userId && 
//             participant.status === "accepted" && 
//             participant.userId.toString() !== userId.toString()) {
          
//           // Refund entry fee
//           const refundAmount = pool.pointsToJoin || 0;
//           if (refundAmount > 0) {
//             await User.findByIdAndUpdate(participant.userId, {
//               $inc: { totalPoints: refundAmount }
//             });
//           }

//           // Notify participant about pool deletion
//           try {
//             await sendInAppNotification(participant.userId, {
//               type: "pool_deleted",
//               title: "Pool Deleted",
//               message: `The pool "${pool.poolName}" has been deleted by the creator. Your ${refundAmount} points have been refunded.`,
//               data: {
//                 poolId: pool._id,
//                 poolName: pool.poolName,
//                 pointsRefunded: refundAmount
//               }
//             });
//           } catch (notifError) {
//             console.log("Notification error (non-critical):", notifError.message);
//           }
//         }
//       }

//       try {
//         await InviteLink.deleteMany({ poolId: pool._id });
//       } catch (inviteError) {
//         console.log("InviteLink deletion skipped:", inviteError.message);
//       }
//     }

//     // Delete all pools created by user
//     await Pool.deleteMany({ createdBy: userId });

//     // ==== 2. HANDLE POOLS WHERE USER IS A PARTICIPANT ====
//     const participatingPools = await Pool.find({
//       "participants.userId": userId,
//       createdBy: { $ne: userId }
//     });

//     for (const pool of participatingPools) {
//       const participant = pool.participants.find(
//         p => p.userId && p.userId.toString() === userId.toString()
//       );

//       if (participant && participant.status === "accepted") {
//         // Notify pool creator about participant leaving
//         try {
//           await sendInAppNotification(pool.createdBy, {
//             type: "participant_left",
//             title: "Participant Left Pool",
//             message: `${user.name} has left the pool "${pool.poolName}" due to account deletion.`,
//             data: {
//               poolId: pool._id,
//               poolName: pool.poolName,
//               userId: userId
//             }
//           });
//         } catch (notifError) {
//           console.log("Notification error (non-critical):", notifError.message);
//         }
//       }

//       // Remove user from participants array
//       pool.participants = pool.participants.filter(
//         p => !p.userId || p.userId.toString() !== userId.toString()
//       );

//       // Remove from leaderboard if present
//       pool.leaderboard = pool.leaderboard.filter(
//         l => !l.userId || l.userId.toString() !== userId.toString()
//       );

//       await pool.save();
//     }

//     // ==== 3. DELETE USER NOTIFICATIONS ====
//     await Notification.deleteMany({ userId: userId });

//     // ==== 4. DELETE INVITE LINKS CREATED BY USER ====
//     try {
//       await InviteLink.deleteMany({ inviterId: userId });
//     } catch (inviteError) {
//       console.log("InviteLink deletion skipped:", inviteError.message);
//     }

//     // ==== 5. FINALLY DELETE USER ====
//     await User.findByIdAndDelete(userId);

//     res.status(200).json({
//       status: "success",
//       message: "Account deleted successfully. All your pools and data have been removed.",
//       data: {
//         poolsDeleted: createdPools.length,
//         poolsLeft: participatingPools.length
//       }
//     });

//   } catch (error) {
//     console.error("Delete account error:", error);
//     res.status(500).json({
//       status: "fail",
//       message: "Something went wrong while deleting your account",
//       error: error.message
//     });
//   }
// });

router.post('/api/register',async(req,res)=>
    {
    try {
        const {name ,email,phone,password}=req.body;
        const exituser = await User.findOne({email})
       { if(exituser){
            return res.status(400).json({message:"user already exist"})
        }}
        const phonenum = await User.findOne({phone})

         if(phonenum){
            return res.status(400).json({message:"user already exist"})
        }
           
        const hashedPassword = await bcrypt.hash(password ,10)
        const newuser =  new User({
            name,
            email,
            phone,
            password:hashedPassword
        })

        const saveduser = await newuser.save();
        const token =jwt.sign({
            userId:saveduser._id},"manishkumartokendata",{expiresIn:"7d"})
            const userData = saveduser.toObject();
      delete userData.password;

      res.status(201).json({
        status: true,
        message: 'User registration successful',
        user: userData,
        token,
      });

    } catch (error) {
        res.status(500).json({message:"server error "})
    }
})

router.post('/api/login', async (req, res) => {
    try {
        const { email, phone, password } = req.body;
       
        if (!email && !phone) {
            return res.status(400).json({ message: "Please provide email or phone" });
        }

        const exituser = await User.findOne({
            $or: [
                { email: email || null },
                { phone: phone || null }
            ]
        });
        if (!exituser) {
            return res.status(400).json({ message: "User does not exist" });
        }

        const isMatch = await bcrypt.compare(password, exituser.password);
        if (!isMatch) {
            return res.status(400).json({ message: "Invalid credentials" });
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
        res.status(500).json({ message: "Server error" });   
    }
});

router.post("/api/auth/forgot-password-request-otp"  ,async(req,res)=>{
    try {
        const {email}= req.body;
        if (!email) {
          return res.status(400).json({message:"please provide email"})  
        }
        const user = await User.findOne({email});
        if(!user){
            return res.status(200).json({message:"if this email is registered ,an otp has been sent"})
        }
        const otp = Math.floor(1000+ Math.random()*9000)
        
await OTP.deleteMany({ email });
const newOTP = new OTP({
    email,
    otp
})
 await newOTP.save();
const emailSent= await sendOTPEmail(email,otp)
  if (!emailSent) {
            return res.status(500).json({
                status: "fail",
                message: "Something went wrong"
            });
        }
           res.status(200).json({
            status: "success",
            message: "If this email is registered, an OTP has been sent"
        });
    } catch (error) {
        res.status(500).json({message:"something went wrong"})
    }
})

router.post('/api/auth/forgot-password-request-otp', async (req, res) => {
    try {
        const { email } = req.body;

        // Validate input
        if (!email) {
            return res.status(400).json({
                status: "fail",
                message: "Email is required"
            });
        }

        // Check if user exists
        const user = await User.findOne({ email });

        // Always return success message for security (don't reveal if email exists)
        if (!user) {
            return res.status(200).json({
                status: "success",
                message: "If this email is registered, an OTP has been sent"
            });
        }

        // Generate 4-digit OTP
        const otp = Math.floor(1000 + Math.random() * 9000);

        // Delete any existing OTPs for this email
        await OTP.deleteMany({ email });

        // Save new OTP
        const newOTP = new OTP({
            email,
            otp
        });
        await newOTP.save();

        // Send OTP via email
        const emailSent = await sendOTPEmail(email, otp);

        if (!emailSent) {
            return res.status(500).json({
                status: "fail",
                message: "Something went wrong"
            });
        }

        res.status(200).json({
            status: "success",
            message: "If this email is registered, an OTP has been sent"
        });

    } catch (error) {
        console.error("Forgot password error:", error);
        res.status(500).json({
            status: "fail",
            message: "Something went wrong"
        });
    }
});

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
// router.delete('/api/auth/delete-account', authMiddleware, async (req, res) => {
//   try {
//     const userId = req.user._id;

//     // ==== FIND USER ====
//     const user = await User.findById(userId);
//     if (!user) {
//       return res.status(404).json({
//         status: "fail",
//         message: "User not found"
//       });
//     }

//     // ==== 1. POOLS CREATED BY USER ====
//     const createdPools = await Pool.find({ createdBy: userId });

//     for (const pool of createdPools) {
//       // Refund accepted participants (except creator)
//       for (const participant of pool.participants) {
//         if (
//           participant.userId &&
//           participant.status === "accepted" &&
//           participant.userId.toString() !== userId.toString()
//         ) {
//           await User.findByIdAndUpdate(participant.userId, {
//             $inc: { totalPoints: pool.pointsToJoin }
//           });
//         }
//       }

//       // Delete invite links for pool
//       await InviteLink.deleteMany({ poolId: pool._id });
//     }

//     // Delete all pools created by user
//     await Pool.deleteMany({ createdBy: userId });

//     // ==== 2. POOLS WHERE USER IS A PARTICIPANT ====
//     const participatingPools = await Pool.find({
//       "participants.userId": userId,
//       createdBy: { $ne: userId }
//     });

//     let refundedPoints = 0;

//     for (const pool of participatingPools) {
//       const participant = pool.participants.find(
//         p => p.userId && p.userId.toString() === userId.toString()
//       );

//       if (participant && participant.status === "accepted") {
//         refundedPoints += pool.pointsToJoin;
//       }

//       // ✅ ATOMIC UPDATE — NO VALIDATION
//       await Pool.updateOne(
//         { _id: pool._id },
//         {
//           $pull: {
//             participants: { userId: userId },
//             leaderboard: { userId: userId }
//           }
//         }
//       );
//     }

//     // Refund total points to deleted user (before deletion)
//     if (refundedPoints > 0) {
//       await User.findByIdAndUpdate(userId, {
//         $inc: { totalPoints: refundedPoints }
//       });
//     }

//     // ==== 3. DELETE USER NOTIFICATIONS ====
//     await Notification.deleteMany({ userId: userId });

//     // ==== 4. DELETE INVITE LINKS CREATED BY USER ====
//     await InviteLink.deleteMany({ inviterId: userId });

//     // ==== 5. DELETE USER ====
//     await User.findByIdAndDelete(userId);

//     res.status(200).json({
//       status: "success",
//       message: "Account deleted successfully. All your pools and data have been removed.",
//       data: {
//         poolsDeleted: createdPools.length,
//         poolsLeft: participatingPools.length,
//         pointsRefunded: refundedPoints
//       }
//     });

//   } catch (error) {
//     console.error("Delete account error:", error);
//     res.status(500).json({
//       status: "fail",
//       message: "Something went wrong while deleting your account",
//       error: error.message
//     });
//   }
// });

// router.delete('/api/auth/delete-account', authMiddleware, async (req, res) => {
//   try {
//     const userId = req.user._id;

//     // Find user
//     const user = await User.findById(userId);
//     if (!user) {
//       return res.status(404).json({
//         status: "fail",
//         message: "User not found"
//       });
//     }

//     // ==== 1. HANDLE POOLS CREATED BY USER ====
//     const createdPools = await Pool.find({ createdBy: userId });

//     for (const pool of createdPools) {
//       // Refund points to all accepted participants (except the creator)
//       for (const participant of pool.participants) {
//         if (participant.userId && 
//             participant.status === "accepted" && 
//             participant.userId.toString() !== userId.toString()) {
          
//           // Refund entry fee
//           await User.findByIdAndUpdate(participant.userId, {
//             $inc: { totalPoints: pool.pointsToJoin }
//           });

//           // Notify participant about pool deletion
         
//         }
//       }

//       // Delete associated invite links
//       await InviteLink.deleteMany({ poolId: pool._id });
//     }

//     // Delete all pools created by user
//     await Pool.deleteMany({ createdBy: userId });

//     // ==== 2. HANDLE POOLS WHERE USER IS A PARTICIPANT ====
//     const participatingPools = await Pool.find({
//       "participants.userId": userId,
//       createdBy: { $ne: userId }
//     });

//     for (const pool of participatingPools) {
//       const participant = pool.participants.find(
//         p => p.userId && p.userId.toString() === userId.toString()
//       );

//       if (participant && participant.status === "accepted") {
//         // Refund entry fee to the user being deleted
//         user.totalPoints += pool.pointsToJoin;

//         // Notify pool creator about participant leaving
       
//       }

//       // Remove user from participants array
//       pool.participants = pool.participants.filter(
//         p => !p.userId || p.userId.toString() !== userId.toString()
//       );

//       // Remove from leaderboard if present
//       pool.leaderboard = pool.leaderboard.filter(
//         l => !l.userId || l.userId.toString() !== userId.toString()
//       );

//       await pool.save();
//     }

//     // ==== 3. DELETE USER NOTIFICATIONS ====
//     await Notification.deleteMany({ userId: userId });

//     // ==== 4. DELETE INVITE LINKS CREATED BY USER ====
//     await InviteLink.deleteMany({ inviterId: userId });

//     // ==== 5. FINALLY DELETE USER ====
//     await User.findByIdAndDelete(userId);

//     res.status(200).json({
//       status: "success",
//       message: "Account deleted successfully. All your pools and data have been removed.",
//       data: {
//         poolsDeleted: createdPools.length,
//         poolsLeft: participatingPools.length,
//         pointsRefunded: user.totalPoints
//       }
//     });

//   } catch (error) {
//     console.error("Delete account error:", error);
//     res.status(500).json({
//       status: "fail",
//       message: "Something went wrong while deleting your account",
//       error: error.message
//     });
//   }
// });
// router.delete('/api/auth/delete-account', authMiddleware, async (req, res) => {
//     try {
//         const userId = req.user.userId; 

//         const user = await User.findById(userId);
//         if (!user) {
//             return res.status(404).json({
//                 status: "fail",
//                 message: "User not found"
//             });
//         }

//         await User.findByIdAndDelete(userId);

//         res.status(200).json({
//             status: "success",
//             message: "Account deleted successfully"
//         });
//     } catch (error) {
//         console.error("Delete account error:", error);
//         res.status(500).json({
//             status: "fail",
//             message: "Something went wrong"
//         });
//     }
// });
router.get("/api/auth/profile", authMiddleware, async (req, res) => {
  try {
    // req.user already contains the full user document from middleware
    const userData = req.user.toObject();
    delete userData.password;
    
    res.status(200).json({
      status: true,
      message: "Profile fetched successfully",
      user: userData
    });
  } catch (err) {
    res.status(500).json({ 
      status: false,
      message: "Server error", 
      details: err.message 
    });
  }
});
router.get("/api/users",authMiddleware, async (req, res) => {
  try {
    const users = await User.find({}, "name _id");
    res.status(200).json(users);
  } catch (error) {
    res.status(500).json({ message: "Server error" });
  }
});
router.post('/api/auth/reset-password-with-otp', async (req, res) => {
    try {
        const { email, otp, newPassword } = req.body;

        // Validate input
        if (!email || !otp) {
            return res.status(400).json({
                status: "fail",
                message: "Email and OTP are required"
            });
        }

        // Find and verify OTP
        const otpRecord = await OTP.findOne({ email, otp: Number(otp) });

        if (!otpRecord) {
            return res.status(400).json({
                status: "fail",
                message: "Invalid or expired OTP"
            });
        }

        // If newPassword provided, reset password
        if (newPassword) {
            // Validate password
            if (newPassword.length < 6) {
                return res.status(400).json({
                    status: "fail",
                    message: "Password must be at least 6 characters"
                });
            }

            // Find user
            const user = await User.findOne({ email });

            if (!user) {
                return res.status(400).json({
                    status: "fail",
                    message: "User not found"
                });
            }

            // Hash new password
            const hashedPassword = await bcrypt.hash(newPassword, 10);

            // Update password
            user.password = hashedPassword;
            await user.save();

            // Delete OTP after successful password reset
            await OTP.deleteOne({ _id: otpRecord._id });

            return res.status(200).json({
                status: "success",
                message: "Password reset successful"
            });
        }

        // If no newPassword, just verify OTP
        res.status(200).json({
            status: "success",
            message: "Otp verification successful"
        });

    } catch (error) {
        console.error("Reset password error:", error);
        res.status(500).json({
            status: "fail",
            message: "Invalid or expired OTP"
        });
    }
});

router.post('/api/auth/reset-password', async (req, res) => {
    try {
        const { email, newPassword } = req.body;

        // Validate input
        if (!email || !newPassword) {
            return res.status(400).json({
                status: "fail",
                message: "Email and new password are required"
            });
        }

        // Validate password
        if (newPassword.length < 6) {
            return res.status(400).json({
                status: "fail",
                message: "Password must be at least 6 characters"
            });
        }

        // Find user
        const user = await User.findOne({ email });

        if (!user) {
            return res.status(400).json({
                status: "fail",
                message: "Something went wrong"
            });
        }

        // Hash new password
        const hashedPassword = await bcrypt.hash(newPassword, 10);

        // Update password
        user.password = hashedPassword;
        await user.save();

        res.status(200).json({
            status: "success",
            message: "Password reset successful"
        });

    } catch (error) {
        console.error("Reset password error:", error);
        res.status(500).json({
            status: "fail",
            message: "Something went wrong"
        });
    }
});


router.get('/api',authMiddleware,(req,res)=>{
    res.send("user route work")
})

module.exports = router;


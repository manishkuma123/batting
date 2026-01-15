// ✅ FIXED: Pool Result API - Only show after user prediction + result declared
router.get("/pool/result", auth, async (req, res) => {
  try {
    const userId = req.user._id;

    const pools = await Pool.find({
      $or: [
        { createdBy: userId },
        { "participants.userId": userId }
      ]
    })
      .select("poolName category participants status correctPrediction pointsToJoin resultDeclaredAt updatedAt")
      .sort({ updatedAt: -1 });

    // ✅ FILTER: Only completed pools where user has submitted prediction
    const completedPools = pools.filter(pool => {
      if (pool.status !== "completed") return false;
      
      const participant = pool.participants?.find(
        p => p.userId?.toString() === userId.toString()
      );
      
      // ✅ Only show if user submitted a prediction
      return participant && participant.prediction;
    });

    if (!completedPools.length) {
      return res.status(200).json({
        status: "success",
        message: "No results available yet",
        data: []
      });
    }

    // Fetch categories
    const categoryIds = [];
    const categoryNames = [];

    completedPools.forEach(pool => {
      if (pool.category) {
        const isObjectId = /^[0-9a-fA-F]{24}$/.test(pool.category);
        isObjectId ? categoryIds.push(pool.category) : categoryNames.push(pool.category);
      }
    });

    const categories = await Category.find({
      $or: [
        { _id: { $in: [...new Set(categoryIds)] } },
        { name: { $in: [...new Set(categoryNames)] } }
      ]
    });

    const categoryMapById = {};
    const categoryMapByName = {};

    categories.forEach(cat => {
      const data = { id: cat._id, name: cat.name, icon: cat.icon };
      categoryMapById[cat._id.toString()] = data;
      categoryMapByName[cat.name] = data;
    });

    let totalEarnedPoints = 0;
    let totalLostPoints = 0;

    const results = completedPools.map(pool => {
      const participant = pool.participants?.find(
        p => p.userId?.toString() === userId.toString()
      );

      let categoryDetails = null;
      if (pool.category) {
        const isObjectId = /^[0-9a-fA-F]{24}$/.test(pool.category);
        categoryDetails = isObjectId
          ? categoryMapById[pool.category.toString()]
          : categoryMapByName[pool.category];
      }

      let displayPoints = 0;
      let userResult = "lost";
      let userPrediction = participant?.prediction || null;
      let pointsLost = 0;

      if (participant.resultStatus === "won") {
        displayPoints = participant.pointsEarned || 0;
        userResult = "won";
        totalEarnedPoints += displayPoints;
      } else {
        // ✅ User lost - show points deducted
        pointsLost = pool.pointsToJoin;
        totalLostPoints += pointsLost;
      }

      return {
        id: pool._id,
        title: pool.poolName,
        category: categoryDetails?.name || null,
        categoryIcon: categoryDetails?.icon || null,
        prediction: userPrediction,
        correctAnswer: pool.correctPrediction,
        declaredAt: pool.resultDeclaredAt,
        resultInfo: {
          userResult, // "won" or "lost"
          pointsEarned: displayPoints,
          pointsLost: pointsLost,
          rank: participant?.rank || null,
          displayText: userResult === "won" 
            ? `+${displayPoints} Points` 
            : `-${pointsLost} Points`
        }
      };
    });

    res.status(200).json({
      status: "success",
      message: "Results fetched successfully",
      summary: {
        totalEarnedPoints,
        totalLostPoints,
        netPoints: totalEarnedPoints - totalLostPoints
      },
      data: results
    });
  } catch (err) {
    console.error("Pool results error:", err);
    res.status(500).json({
      status: "error",
      message: err.message
    });
  }
});

// ✅ FIXED: Head-to-Head API - Only count completed pools with declared results
router.get("/pool/head-to-head", auth, async (req, res) => {
  try {
    const userId = req.user._id;

    // ✅ Only fetch COMPLETED pools where result is declared
    const userPools = await Pool.find({
      "participants.userId": userId,
      "participants.status": "accepted",
      status: "completed", // ✅ Must be completed
      correctPrediction: { $exists: true, $ne: null } // ✅ Result must be declared
    }).populate("participants.userId", "name avatar");
    
    const h2hMap = {};
    
    userPools.forEach(pool => {
      const acceptedParticipants = pool.participants.filter(
        p => p.status === "accepted" && p.userId && p.prediction // ✅ Must have prediction
      );

      acceptedParticipants.forEach(participant => {
        if (participant.userId._id.toString() === userId.toString()) return;
        
        const opponentId = participant.userId._id.toString();
        
        if (!h2hMap[opponentId]) {
          h2hMap[opponentId] = {
            opponent: participant.userId,
            poolsPlayedTogether: 0,
            userWins: 0,
            opponentWins: 0,
            userTotalPoints: 0,
            opponentTotalPoints: 0
          };
        }

        h2hMap[opponentId].poolsPlayedTogether++;
        
        // Find both users in this pool
        const currentUser = pool.participants.find(
          p => p.userId?._id.toString() === userId.toString()
        );
        const currentOpponent = pool.participants.find(
          p => p.userId?._id.toString() === opponentId
        );

        // ✅ Only count points if result is declared
        if (pool.correctPrediction) {
          const userPoints = currentUser?.pointsEarned || 0;
          const opponentPoints = currentOpponent?.pointsEarned || 0;

          h2hMap[opponentId].userTotalPoints += userPoints;
          h2hMap[opponentId].opponentTotalPoints += opponentPoints;

          // Track wins
          if (currentUser?.resultStatus === "won") {
            h2hMap[opponentId].userWins++;
          }
          if (currentOpponent?.resultStatus === "won") {
            h2hMap[opponentId].opponentWins++;
          }
        }
      });
    });

    const h2hStats = Object.values(h2hMap).map(stat => ({
      player1: {
        id: userId,
        name: req.user.name,
        avatar: req.user.avatar
      },
      player2: {
        id: stat.opponent._id,
        name: stat.opponent.name,
        avatar: stat.opponent.avatar
      },
      poolsPlayedTogether: stat.poolsPlayedTogether,
      player1Wins: stat.userWins,
      player2Wins: stat.opponentWins,
      player1TotalPoints: stat.userTotalPoints,
      player2TotalPoints: stat.opponentTotalPoints,
      pointsDifference: Math.abs(stat.userTotalPoints - stat.opponentTotalPoints)
    }));

    // Sort by most pools played together
    h2hStats.sort((a, b) => b.poolsPlayedTogether - a.poolsPlayedTogether);

    res.status(200).json({
      status: "success",
      message: "Head-to-head stats fetched successfully",
      data: h2hStats
    });

  } catch (err) {
    res.status(500).json({
      status: "error",
      message: err.message
    });
  }
});

// ✅ ENHANCED: Reopen endpoint - Clear all result data properly
router.post("/pool/:poolId/reopen", auth, async (req, res) => {
  try {
    const userId = req.user._id;
    const { poolId } = req.params;

    const pool = await Pool.findById(poolId).populate("participants.userId", "name email");

    if (!pool) {
      return res.status(404).json({
        status: "error",
        message: "Pool not found"
      });
    }

    if (pool.createdBy.toString() !== userId.toString()) {
      return res.status(403).json({
        status: "error",
        message: "Only the pool creator can reopen this pool"
      });
    }

    if (!pool.correctPrediction || pool.status !== "completed") {
      return res.status(400).json({
        status: "error",
        message: "Pool has not been completed yet"
      });
    }

    const winnersRefunded = [];
    
    // ✅ Refund points to winners
    for (const participant of pool.participants) {
      if (participant.pointsEarned && participant.pointsEarned > 0 && participant.userId) {
        await User.findByIdAndUpdate(participant.userId._id, {
          $inc: { totalPoints: -participant.pointsEarned }
        });

        winnersRefunded.push({
          userId: participant.userId._id,
          name: participant.name,
          pointsRefunded: participant.pointsEarned
        });

        await sendInAppNotification(participant.userId._id, {
          type: "pool_reopened",
          title: "Pool Reopened",
          message: `"${pool.poolName}" has been reopened. Your ${participant.pointsEarned} points have been refunded.`,
          data: {
            poolId: pool._id,
            poolName: pool.poolName,
            pointsRefunded: participant.pointsEarned
          }
        });
      }
    }

    // ✅ RESET ALL PARTICIPANT DATA
    pool.participants.forEach(participant => {
      if (participant.status === "accepted") {
        participant.prediction = null;
        participant.predictionSubmittedAt = null;
        participant.resultStatus = null;
        participant.pointsEarned = 0;
        participant.score = 0;
        participant.rank = null;
      }
    });

    // ✅ RESET ALL POOL RESULT DATA
    pool.correctPrediction = null;
    pool.resultDeclaredAt = null;
    pool.status = "active";
    pool.leaderboard = [];

    await pool.save();

    // Notify all participants
    for (const participant of pool.participants) {
      if (participant.userId && participant.status === "accepted") {
        if (!winnersRefunded.find(w => w.userId.toString() === participant.userId._id.toString())) {
          await sendInAppNotification(participant.userId._id, {
            type: "pool_reopened",
            title: "Pool Reopened",
            message: `"${pool.poolName}" has been reopened. Submit your prediction again.`,
            data: {
              poolId: pool._id,
              poolName: pool.poolName
            }
          });
        }
      }
    }

    res.status(200).json({
      status: "success",
      message: "Pool reopened successfully. All results and predictions cleared.",
      data: {
        poolId: pool._id,
        poolName: pool.poolName,
        status: pool.status,
        winnersRefunded: winnersRefunded.length,
        totalPointsRefunded: winnersRefunded.reduce((sum, w) => sum + w.pointsRefunded, 0)
      }
    });

  } catch (err) {
    console.error("Reopen pool error:", err);
    res.status(500).json({
      status: "error",
      message: err.message
    });
  }
});
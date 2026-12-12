const express = require('express');
const router = express.Router();
const Fight = require('../models/Fight');
const Bet = require('../models/Bet');
const User = require('../models/User');
const { requireAdmin } = require('../middleware/adminMiddleware');

// 🆕 Google Gemini AI Integration
const { GoogleGenerativeAI } = require('@google/generative-ai');

// 🔒 SECURITY FIRST: API Key from environment variables (never hardcode!)
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
let genAI = null;
let geminiModel = null;

if (GEMINI_API_KEY) {
  try {
    genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
    geminiModel = genAI.getGenerativeModel({ model: 'gemini-2.0-flash' }); // 🚀 Fast & Free tier
    console.log('✅ Google Gemini AI initialized successfully');
  } catch (error) {
    console.error('❌ Google Gemini AI initialization failed:', error.message);
  }
} else {
  console.warn('⚠️ GEMINI_API_KEY not found. AI features will use Smart Algorithm fallback.');
}

// 🚀 HIGH TRAFFIC: Rate Limiting Cache (In-memory, resets on server restart)
const aiRequestCache = new Map();
const RATE_LIMIT_WINDOW = 60 * 1000; // 1 minute
const MAX_REQUESTS_PER_WINDOW = 10; // 10 requests per minute (Free tier limit)

function checkRateLimit(clientId) {
  const now = Date.now();
  const clientData = aiRequestCache.get(clientId) || { count: 0, resetTime: now + RATE_LIMIT_WINDOW };
  
  if (now > clientData.resetTime) {
    clientData.count = 0;
    clientData.resetTime = now + RATE_LIMIT_WINDOW;
  }
  
  clientData.count++;
  aiRequestCache.set(clientId, clientData);
  
  return clientData.count <= MAX_REQUESTS_PER_WINDOW;
}

// 🔒 SECURITY FIRST: የግቤት መረጃ ማረጋገጫ እና ማጽዳት (Input Validation & Sanitization)
const validateFightInput = (data) => {
  const errors = [];
  if (!data.fighter1 || !data.fighter1.name || !data.fighter1.name.trim()) {
    errors.push('የፋይተር 1 ስም ያስፈልጋል');
  }
  if (!data.fighter2 || !data.fighter2.name || !data.fighter2.name.trim()) {
    errors.push('የፋይተር 2 ስም ያስፈልጋል');
  }
  if (!data.date) {
    errors.push('የፋይት ቀን ያስፈልጋል');
  } else if (isNaN(Date.parse(data.date))) {
    errors.push('ትክክለኛ ያልሆነ የቀን ቅርጸት');
  }
  
  const name1 = data.fighter1?.name?.trim();
  const name2 = data.fighter2?.name?.trim();
  
  if (name1 && name1.length > 50) errors.push('የፋይተር 1 ስም በጣም ረጅም ነው (ከ50 ቁምፊ በታች)');
  if (name2 && name2.length > 50) errors.push('የፋይተር 2 ስም በጣም ረጅም ነው (ከ50 ቁምፊ በታች)');
  
  return errors;
};

// 🆕 SMART ALGORITHM: Calculate fighter analytics (Win Rate, Recent Form, Streak)
function calculateFighterAnalytics(fighterName, fights) {
  let wins = 0;
  let losses = 0;
  let draws = 0;
  const recentForm = [];
  let currentStreak = 0;
  let streakType = 'none';

  fights.forEach((fight, index) => {
    const isFighter1 = fight.fighter1.name === fighterName;
    
    let result = 'D';
    if (fight.winner === 'draw') {
      draws++;
      result = 'D';
    } else if ((fight.winner === 'red' && isFighter1) || (fight.winner === 'blue' && !isFighter1)) {
      wins++;
      result = 'W';
    } else {
      losses++;
      result = 'L';
    }

    if (index < 5) {
      recentForm.push(result);
    }
  });

  // Recalculate streak properly from the beginning (most recent first)
  currentStreak = 0;
  streakType = 'none';
  for (let i = 0; i < fights.length; i++) {
    const fight = fights[i];
    const isFighter1 = fight.fighter1.name === fighterName;
    let result = 'D';
    if (fight.winner === 'draw') result = 'D';
    else if ((fight.winner === 'red' && isFighter1) || (fight.winner === 'blue' && !isFighter1)) result = 'W';
    else result = 'L';

    if (i === 0) {
      streakType = result === 'W' ? 'win' : result === 'L' ? 'loss' : 'draw';
      currentStreak = 1;
    } else if (result === (streakType === 'win' ? 'W' : streakType === 'loss' ? 'L' : 'D')) {
      currentStreak++;
    } else {
      break;
    }
  }

  const total = fights.length;
  const winRate = total > 0 ? Math.round((wins / total) * 100) : 0;
  const lossRate = total > 0 ? Math.round((losses / total) * 100) : 0;
  const drawRate = total > 0 ? Math.round((draws / total) * 100) : 0;

  return {
    total,
    wins,
    losses,
    draws,
    winRate,
    lossRate,
    drawRate,
    recentForm: recentForm.reverse(),
    currentStreak,
    streakType
  };
}

// 🆕 SMART ALGORITHM: AI Prediction between two fighters (Fallback)
function calculateAIPrediction(analytics1, analytics2) {
  let score1 = analytics1.winRate;
  let score2 = analytics2.winRate;

  const recentFormBonus = (form) => {
    let bonus = 0;
    form.forEach((result, index) => {
      const weight = 5 - index;
      if (result === 'W') bonus += weight * 3;
      else if (result === 'L') bonus -= weight * 3;
    });
    return bonus;
  };

  score1 += recentFormBonus(analytics1.recentForm);
  score2 += recentFormBonus(analytics2.recentForm);

  if (analytics1.streakType === 'win' && analytics1.currentStreak >= 3) {
    score1 += 10;
  }
  if (analytics2.streakType === 'win' && analytics2.currentStreak >= 3) {
    score2 += 10;
  }

  score1 = Math.max(score1, 10);
  score2 = Math.max(score2, 10);

  const total = score1 + score2;
  const prediction1 = Math.round((score1 / total) * 100);
  const prediction2 = 100 - prediction1;

  return {
    fighter1Prediction: prediction1,
    fighter2Prediction: prediction2,
    confidence: Math.abs(prediction1 - prediction2) > 20 ? 'high' : Math.abs(prediction1 - prediction2) > 10 ? 'medium' : 'low'
  };
}

// 🆕 GOOGLE GEMINI AI: Generate deep analysis
async function generateGeminiAnalysis(fighter1Name, fighter1Analytics, fighter2Name, fighter2Analytics, headToHead) {
  // 🔒 SECURITY FIRST: Check if AI is available
  if (!geminiModel) {
    return null; // Fallback to Smart Algorithm
  }

  // 🚀 HIGH TRAFFIC: Rate limiting
  const clientId = 'global'; // For simplicity, use global rate limit
  if (!checkRateLimit(clientId)) {
    return null; // Rate limit exceeded, fallback to Smart Algorithm
  }

  try {
    const prompt = `You are a professional boxing analyst. Analyze this upcoming fight:

**Fighter 1: ${fighter1Name}**
- Record: ${fighter1Analytics.wins}W-${fighter1Analytics.losses}L-${fighter1Analytics.draws}D
- Win Rate: ${fighter1Analytics.winRate}%
- Recent Form (last 5): ${fighter1Analytics.recentForm.join(', ')}
- Current Streak: ${fighter1Analytics.currentStreak} ${fighter1Analytics.streakType}

**Fighter 2: ${fighter2Name}**
- Record: ${fighter2Analytics.wins}W-${fighter2Analytics.losses}L-${fighter2Analytics.draws}D
- Win Rate: ${fighter2Analytics.winRate}%
- Recent Form (last 5): ${fighter2Analytics.recentForm.join(', ')}
- Current Streak: ${fighter2Analytics.currentStreak} ${fighter2Analytics.streakType}

**Head-to-Head Record:**
- ${fighter1Name} wins: ${headToHead.fighter1Wins}
- ${fighter2Name} wins: ${headToHead.fighter2Wins}
- Draws: ${headToHead.draws}

Provide a concise analysis in this exact format (max 150 words):

📊 **AI Analysis:**
[Brief analysis of both fighters' strengths and weaknesses]

🔑 **Key Factors:**
✅ [Factor 1]
✅ [Factor 2]
⚠️ [Factor 3]

🎯 **Prediction:** [Fighter Name] - [HIGH/MEDIUM/LOW] CONFIDENCE

💡 **Betting Tip:** [Brief recommendation]

Keep it concise, professional, and data-driven. Do not add any extra text.`;

    const result = await geminiModel.generateContent(prompt);
    const response = await result.response;
    const text = response.text();
    
    return text.trim();
  } catch (error) {
    console.error('Google Gemini AI error:', error.message);
    return null; // Fallback to Smart Algorithm
  }
}

// 1. PUBLIC: ሁሉንም ፋይቶች ማግኘት (ለፊት-ኤንድ ማሳያ)
router.get('/', async (req, res) => {
  try {
    const fights = await Fight.find()
      .populate('organization', 'name') 
      .sort({ date: 1 })
      .limit(100) 
      .select('-bets');
    
    res.json(fights);
  } catch (error) {
    res.status(500).json({ message: 'የሰርቨር ስህተት', error: error.message });
  }
});

// 🆕 2. PUBLIC: Get Fighter History and Advanced Analytics
router.get('/fighter-history', async (req, res) => {
  try {
    const { name } = req.query;
    if (!name || typeof name !== 'string') {
      return res.status(400).json({ success: false, message: 'የፋይተር ስም ያስፈልጋል' });
    }

    const fighterName = name.trim();

    const fights = await Fight.find({
      status: 'finished',
      $or: [
        { 'fighter1.name': fighterName },
        { 'fighter2.name': fighterName }
      ]
    }).sort({ date: -1 }).limit(20); 

    const analytics = calculateFighterAnalytics(fighterName, fights);

    const history = fights.map(fight => {
      const isFighter1 = fight.fighter1.name === fighterName;
      return {
        date: fight.date,
        opponent: isFighter1 ? fight.fighter2.name : fight.fighter1.name,
        opponentRecord: isFighter1 ? fight.fighter2.record : fight.fighter1.record,
        result: fight.winner === 'draw' ? 'Draw' : 
                ((fight.winner === 'red' && isFighter1) || (fight.winner === 'blue' && !isFighter1)) ? 'Win' : 'Loss'
      };
    });

    const upcomingFights = await Fight.find({
      status: { $in: ['upcoming', 'live'] },
      $or: [
        { 'fighter1.name': fighterName },
        { 'fighter2.name': fighterName }
      ]
    }).sort({ date: 1 }).limit(1);

    res.json({
      success: true,
      data: {
        name: fighterName,
        stats: {
          total: analytics.total,
          wins: analytics.wins,
          losses: analytics.losses,
          draws: analytics.draws,
          winRate: analytics.winRate,
          lossRate: analytics.lossRate,
          drawRate: analytics.drawRate,
          recentForm: analytics.recentForm,
          currentStreak: analytics.currentStreak,
          streakType: analytics.streakType
        },
        history,
        nextFight: upcomingFights.length > 0 ? upcomingFights[0] : null
      }
    });
  } catch (error) {
    console.error('Fighter history error:', error);
    res.status(500).json({ success: false, message: 'የሰርቨር ስህተት' });
  }
});

// 🆕 3. PUBLIC: AI Prediction between two fighters (Google Gemini + Smart Algorithm Fallback)
router.get('/fight-prediction', async (req, res) => {
  try {
    const { fighter1, fighter2 } = req.query;
    
    if (!fighter1 || !fighter2 || typeof fighter1 !== 'string' || typeof fighter2 !== 'string') {
      return res.status(400).json({ success: false, message: 'የሁለቱም ፋይተሮች ስም ያስፈልጋል' });
    }

    const fighter1Name = fighter1.trim();
    const fighter2Name = fighter2.trim();

    if (fighter1Name.length > 50 || fighter2Name.length > 50) {
      return res.status(400).json({ success: false, message: 'ስም በጣም ረጅም ነው' });
    }

    const fights1 = await Fight.find({
      status: 'finished',
      $or: [
        { 'fighter1.name': fighter1Name },
        { 'fighter2.name': fighter1Name }
      ]
    }).sort({ date: -1 }).limit(20);

    const fights2 = await Fight.find({
      status: 'finished',
      $or: [
        { 'fighter1.name': fighter2Name },
        { 'fighter2.name': fighter2Name }
      ]
    }).sort({ date: -1 }).limit(20);

    const analytics1 = calculateFighterAnalytics(fighter1Name, fights1);
    const analytics2 = calculateFighterAnalytics(fighter2Name, fights2);

    // 🆕 Smart Algorithm Prediction (Always runs as baseline)
    const smartPrediction = calculateAIPrediction(analytics1, analytics2);

    // 🆕 Head-to-head record
    const headToHead = await Fight.find({
      status: 'finished',
      $or: [
        { 'fighter1.name': fighter1Name, 'fighter2.name': fighter2Name },
        { 'fighter1.name': fighter2Name, 'fighter2.name': fighter1Name }
      ]
    }).sort({ date: -1 }).limit(5);

    let h2hWins1 = 0;
    let h2hWins2 = 0;
    let h2hDraws = 0;

    headToHead.forEach(fight => {
      const fighter1IsRed = fight.fighter1.name === fighter1Name;
      if (fight.winner === 'draw') {
        h2hDraws++;
      } else if ((fight.winner === 'red' && fighter1IsRed) || (fight.winner === 'blue' && !fighter1IsRed)) {
        h2hWins1++;
      } else {
        h2hWins2++;
      }
    });

    const headToHeadData = {
      total: headToHead.length,
      fighter1Wins: h2hWins1,
      fighter2Wins: h2hWins2,
      draws: h2hDraws
    };

    // 🆕 Try Google Gemini AI Analysis
    let geminiAnalysis = null;
    let aiSource = 'smart-algorithm';
    
    if (geminiModel) {
      geminiAnalysis = await generateGeminiAnalysis(
        fighter1Name, analytics1, 
        fighter2Name, analytics2, 
        headToHeadData
      );
      
      if (geminiAnalysis) {
        aiSource = 'google-gemini';
      }
    }

    res.json({
      success: true,
      data: {
        fighter1: {
          name: fighter1Name,
          analytics: analytics1
        },
        fighter2: {
          name: fighter2Name,
          analytics: analytics2
        },
        prediction: smartPrediction,
        headToHead: headToHeadData,
        aiAnalysis: geminiAnalysis, // 🆕 AI Analysis (null if unavailable)
        aiSource: aiSource // 🆕 Track which AI was used
      }
    });
  } catch (error) {
    console.error('Fight prediction error:', error);
    res.status(500).json({ success: false, message: 'የሰርቨር ስህተት' });
  }
});

// 4. ADMIN ONLY: አዲስ ፋይት መጨመር
router.post('/', requireAdmin, async (req, res) => {
  try {
    const { fighter1, fighter2, date, status, organization } = req.body;
    
    const cleanFighter1 = { ...fighter1, name: fighter1.name.trim() };
    const cleanFighter2 = { ...fighter2, name: fighter2.name.trim() };

    const errors = validateFightInput({ fighter1: cleanFighter1, fighter2: cleanFighter2, date });
    if (errors.length > 0) {
      return res.status(400).json({ message: errors.join(', ') });
    }

    const newFight = new Fight({
      fighter1: cleanFighter1,
      fighter2: cleanFighter2,
      date,
      status: status || 'upcoming',
      organization: organization || null, 
      addedBy: req.userId
    });

    await newFight.save();
    res.status(201).json({ message: 'ፋይት በተሳካ ሁኔታ ተጨምሯል', fight: newFight });
  } catch (error) {
    res.status(500).json({ message: 'የሰርቨር ስህተት', error: error.message });
  }
});

// 5. ADMIN ONLY: ፋይት ማስተካከል (Update)
router.put('/:id', requireAdmin, async (req, res) => {
  try {
    const { fighter1, fighter2, date, status, winner, organization } = req.body;
    const updateData = {};
    
    if (fighter1) updateData.fighter1 = { ...fighter1, name: fighter1.name.trim() };
    if (fighter2) updateData.fighter2 = { ...fighter2, name: fighter2.name.trim() };
    if (date) {
      if (isNaN(Date.parse(date))) {
        return res.status(400).json({ message: 'ትክክለኛ ያልሆነ የቀን ቅርጸት' });
      }
      updateData.date = date;
    }
    if (status) updateData.status = status;
    if (winner) updateData.winner = winner;
    if (organization !== undefined) updateData.organization = organization; 

    const fight = await Fight.findByIdAndUpdate(req.params.id, updateData, { new: true });

    if (!fight) {
      return res.status(404).json({ message: 'ፋይት አልተገኘም' });
    }

    res.json({ message: 'ፋይት በተሳካ ሁኔታ ተስተካክሏል', fight });
  } catch (error) {
    res.status(500).json({ message: 'የሰርቨር ስህተት', error: error.message });
  }
});

// 6. ADMIN ONLY: ፋይት መሰረዝ (Delete)
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const activeBetsCount = await Bet.countDocuments({ 
      event: req.params.id, 
      status: { $in: ['open', 'matched'] } 
    });

    if (activeBetsCount > 0) {
      return res.status(400).json({ 
        message: `ይህንን ፋይት መሰረዝ አይቻልም። ${activeBetsCount} ንቁ ግምቶች (active bets) ስላሉት፣ መጀመሪያ ውጤት መግለጽ ወይም ግምቶቹን መሰረዝ አለብዎት።` 
      });
    }

    const fight = await Fight.findByIdAndDelete(req.params.id);
    if (!fight) {
      return res.status(404).json({ message: 'ፋይት አልተገኘም' });
    }
    res.json({ message: 'ፋይት በተሳካ ሁኔታ ተሰርዟል' });
  } catch (error) {
    res.status(500).json({ message: 'የሰርቨር ስህተት', error: error.message });
  }
});

// 7. ADMIN ONLY: አሸናፊ መምረጥ
router.post('/:id/declare-winner', requireAdmin, async (req, res) => {
  try {
    const { winner, winnerName } = req.body;
    const fightId = req.params.id;

    const fight = await Fight.findById(fightId);
    if (!fight) {
      return res.status(404).json({ message: 'ፋይት አልተገኘም' });
    }

    if (fight.status === 'finished') {
      return res.status(400).json({ 
        message: `ይህ ፋይት አስቀድሞ ተጠናቅቋል።` 
      });
    }

    const matchedBets = await Bet.find({ event: fightId, status: 'matched' });
    let settledCount = 0;
    
    for (const bet of matchedBets) {
      try {
        await Bet.settleBet(bet._id, winner);
        settledCount++;
      } catch (err) {
        console.error(`Failed to settle bet ${bet._id}:`, err.message);
      }
    }

    const openBets = await Bet.find({ event: fightId, status: 'open' });
    let refundedCount = 0;

    for (const bet of openBets) {
      try {
        await User.findByIdAndUpdate(bet.creator, { $inc: { balance: bet.amount } });
        await Bet.findByIdAndUpdate(bet._id, { status: 'cancelled', updatedAt: Date.now() });
        refundedCount++;
      } catch (err) {
        console.error(`Failed to refund open bet ${bet._id}:`, err.message);
      }
    }

    fight.status = 'finished';
    fight.winner = winner;
    fight.finishedAt = new Date();
    
    await fight.save();

    res.json({ 
      message: `አሸናፊው ${winnerName} ተመርጧል። ${settledCount} የተጣመሩ ግምቶች ተከፍለዋል፣ እና ${refundedCount} ያልተጣመሩ ግምቶች ተመልሰዋል። ፋይቱ ወደ "Recently Finished" ተዛውሯል።`,
      settledCount,
      refundedCount
    });
  } catch (error) {
    console.error('Declare winner error:', error);
    res.status(500).json({ message: 'የሰርቨር ስህተት', error: error.message });
  }
});

module.exports = router;

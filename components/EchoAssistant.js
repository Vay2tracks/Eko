// EchoAssistant.js
// Full drop-in replacement — ready to paste.
//
// Notes:
// - Make sure @env is configured (or export keys via process.env).
// - Requires: expo-av, expo-speech, expo-file-system, expo-secure-store, expo-linear-gradient
// - API keys: ASSEMBLYAI_API_KEY, OPENAI_API_KEY (optional fallback), OPENWEATHER_API_KEY, NEWS_API_KEY, ALPHA_VANTAGE_API_KEY (optional), GEOAPIFY_API_KEY (optional)

import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Animated,
  Easing,
  Platform,
} from "react-native";
import { Audio } from "expo-av";
import * as Speech from "expo-speech";
import * as FileSystem from "expo-file-system/legacy";
import * as SecureStore from "expo-secure-store";
import { LinearGradient } from "expo-linear-gradient";

// Prefer @env if available
let _ENV = {};
try {
  // eslint-disable-next-line import/no-unresolved
  _ENV = require("@env");
} catch (e) {
  _ENV = {};
}

const ASSEMBLYAI_API_KEY = (_ENV.ASSEMBLYAI_API_KEY || process.env.ASSEMBLYAI_API_KEY || "").trim();
const OPENAI_API_KEY = (_ENV.OPENAI_API_KEY || process.env.OPENAI_API_KEY || "").trim();
const OPENWEATHER_API_KEY = (_ENV.OPENWEATHER_API_KEY || process.env.OPENWEATHER_API_KEY || "").trim();
const NEWS_API_KEY = (_ENV.NEWS_API_KEY || process.env.NEWS_API_KEY || "").trim();
const ALPHA_VANTAGE_API_KEY = (_ENV.ALPHA_VANTAGE_API_KEY || process.env.ALPHA_VANTAGE_API_KEY || "").trim();
const GEOAPIFY_API_KEY = (_ENV.GEOAPIFY_API_KEY || process.env.GEOAPIFY_API_KEY || "").trim();

// -------------------- CONFIG --------------------
const INACTIVITY_MS = 1 * 60 * 1000; // 1 minute per your request
const FADE_DURATION_MS = 900;
const LAST_RESPONSE_KEY = "eko_last_response_v_final";

// -------------------- HELPERS --------------------

// remove emojis and normalize for TTS
const cleanForSpeech = (text = "") =>
  String(text || "")
    .replace(/[\u{1F300}-\u{1FAFF}]/gu, "")
    .replace(/[\u{1F600}-\u{1F64F}]/gu, "")
    .replace(/[\u{2700}-\u{27BF}]/gu, "")
    .replace(/\s{2,}/g, " ")
    .trim();

// make stock text friendlier for TTS
const speechFriendlyStockText = (display) => {
  if (!display) return "";
  let s = display;
  s = s.replace(/\$/g, " dollars ");
  s = s.replace(/([-+]?\d+(\.\d+)?)\s*%/g, (m, p) => `${p} percent`);
  s = s.replace(/\(\s*-\s*([\d.]+)/g, "down by $1");
  s = s.replace(/\(\s*\+\s*([\d.]+)/g, "up by $1");
  s = s.replace(/\)/g, "");
  return s;
};

// safe fetch helper
async function fetchJson(url, opts) {
  try {
    const r = await fetch(url, opts);
    return await r.json();
  } catch (e) {
    return null;
  }
}

// -------------------- REAL-TIME DATA FUNCTIONS --------------------

// fetch time for city (Geoapify preferred, worldtimeapi fallback)
async function fetchTimeForCity(city) {
  if (!city) return null;
  try {
    // Geoapify geocode -> timezone
    if (GEOAPIFY_API_KEY) {
      const geo = await fetchJson(
        `https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(city)}&limit=1&apiKey=${GEOAPIFY_API_KEY}`
      );
      const lat = geo?.features?.[0]?.properties?.lat;
      const lon = geo?.features?.[0]?.properties?.lon;
      if (lat != null && lon != null) {
        const tz = await fetchJson(
          `https://api.geoapify.com/v1/timezone?lat=${lat}&lon=${lon}&apiKey=${GEOAPIFY_API_KEY}`
        );
        const timeStr = tz?.timezone?.current_local_time || tz?.timezone?.current_time;
        if (timeStr) {
          const dt = new Date(timeStr);
          const display = dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: true });
          return { display, spokenCity: city };
        }
      }
    }

    // worldtimeapi list search
    const tzList = await fetchJson("http://worldtimeapi.org/api/timezone");
    if (Array.isArray(tzList)) {
      const cityLower = city.toLowerCase();
      const found = tzList.find((z) => z.toLowerCase().includes(cityLower) || z.split("/").pop().toLowerCase().includes(cityLower));
      if (found) {
        const tz = await fetchJson(`http://worldtimeapi.org/api/timezone/${encodeURIComponent(found)}`);
        const raw = tz?.datetime || tz?.datetime;
        if (raw) {
          const dt = new Date(raw);
          const display = dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: true });
          return { display, spokenCity: city };
        }
      }
    }

    // fallback: nominatim -> timeapi.io
    const nom = await fetchJson(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(city)}&limit=1`);
    if (nom && nom[0]) {
      const { lat, lon } = nom[0];
      const t = await fetchJson(`https://timeapi.io/api/Time/current/coordinate?latitude=${lat}&longitude=${lon}`);
      const dt = t && t.dateTime ? new Date(t.dateTime) : null;
      if (dt) {
        const display = dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: true });
        return { display, spokenCity: city };
      }
    }
  } catch (e) {
    // ignore but return null
  }
  return null;
}

// WEATHER: current + multi-day (OpenWeather)
async function fetchWeatherCityOrCoords(city, coords, daysRequested = 0) {
  if (!OPENWEATHER_API_KEY) return null;
  try {
    let lat, lon, country;
    if (city) {
      const geo = await fetchJson(
        `https://api.openweathermap.org/geo/1.0/direct?q=${encodeURIComponent(city)}&limit=1&appid=${OPENWEATHER_API_KEY}`
      );
      if (!geo || !geo.length) return null;
      lat = geo[0].lat;
      lon = geo[0].lon;
      country = geo[0].country;
    } else if (coords && coords.lat && coords.lon) {
      lat = coords.lat;
      lon = coords.lon;
    } else {
      return null;
    }

    const units = country === "US" ? "imperial" : "metric";
    const tempUnit = units === "imperial" ? "°F" : "°C";

    if (daysRequested > 0) {
      const f = await fetchJson(
        `https://api.openweathermap.org/data/2.5/forecast?lat=${lat}&lon=${lon}&units=${units}&appid=${OPENWEATHER_API_KEY}`
      );
      if (!f || !f.list) return null;

      const forecastByDay = {};
      for (const entry of f.list) {
        const date = entry.dt_txt.split(" ")[0];
        if (!forecastByDay[date]) forecastByDay[date] = [];
        forecastByDay[date].push(entry);
      }
      const today = new Date().toISOString().split("T")[0];
      const dates = Object.keys(forecastByDay).filter((d) => d > today).slice(0, Math.min(daysRequested, 5));
      if (!dates.length) return null;

      let reply = `Forecast for next ${dates.length} day(s):`;
      for (const d of dates) {
        const entries = forecastByDay[d];
        const avgTemp = entries.reduce((s, e) => s + e.main.temp, 0) / entries.length;
        const counts = {};
        for (const e of entries) {
          const m = e.weather?.[0]?.main || "Clear";
          counts[m] = (counts[m] || 0) + 1;
        }
        const common = Object.keys(counts).sort((a, b) => counts[a] - counts[b]).pop();
        const label = new Date(d).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
        reply += `\n${label}: ${common.toLowerCase()}, around ${avgTemp.toFixed(1)}${tempUnit}.`;
      }
      return { display: reply, spoken: reply };
    }

    const cur = await fetchJson(
      `https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&units=${units}&appid=${OPENWEATHER_API_KEY}`
    );
    if (!cur) return null;
    const cityName = cur.name || city || "the location";
    const temp = Math.round(cur.main.temp);
    const cond = cur.weather?.[0]?.description || "clear";
    const display = `${cityName}: ${temp}${tempUnit}, ${cond}`;
    const spoken = `The weather in ${cityName} is ${cond} with a temperature of ${temp} degrees ${tempUnit === "°F" ? "Fahrenheit" : "Celsius"}.`;
    return { display, spoken };
  } catch (e) {
    console.error("fetchWeatherCityOrCoords error", e);
    return null;
  }
}

// NEWS: NewsAPI default to US
async function fetchTopHeadlines(country = "us", count = 5) {
  if (!NEWS_API_KEY) return null;
  try {
    const url = `https://newsapi.org/v2/top-headlines?country=${country}&pageSize=${count}&apiKey=${NEWS_API_KEY}`;
    const data = await fetchJson(url);
    if (!data || !data.articles) return null;
    return data.articles.slice(0, count).map((a) => a.title).filter(Boolean);
  } catch (e) {
    return null;
  }
}

// STOCK: Yahoo Finance -> AlphaVantage fallback
async function fetchStock(symbol) {
  if (!symbol) return null;
  const s = symbol.toUpperCase();
  try {
    try {
      const y = await fetchJson(`https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(s)}`);
      const q = y?.quoteResponse?.result?.[0];
      if (q && typeof q.regularMarketPrice === "number") {
        const price = Number(q.regularMarketPrice);
        const change = Number(q.regularMarketChange ?? 0);
        const percent = Number(q.regularMarketChangePercent ?? 0);
        const direction = change >= 0 ? "up" : "down";
        const display = `${(q.symbol || s)}: $${price.toFixed(2)} (${direction} ${Math.abs(change).toFixed(2)}, ${Math.abs(percent).toFixed(2)}%)`;
        const spoken = `${q.shortName || q.symbol || s} is trading at ${price.toFixed(2)} dollars, ${direction} by ${Math.abs(change).toFixed(2)} dollars, ${Math.abs(percent).toFixed(2)} percent.`;
        return { display, spoken };
      }
    } catch (yErr) {
      // continue to fallback
    }

    if (ALPHA_VANTAGE_API_KEY) {
      const av = await fetchJson(
        `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(s)}&apikey=${ALPHA_VANTAGE_API_KEY}`
      );
      if (av?.["Global Quote"] && av["Global Quote"]["05. price"]) {
        const quote = av["Global Quote"];
        const price = parseFloat(quote["05. price"]);
        const change = parseFloat(quote["09. change"] ?? 0);
        const percentRaw = quote["10. change percent"] ?? "";
        const percent = parseFloat(String(percentRaw).replace("%", "") || 0);
        const direction = change >= 0 ? "up" : "down";
        const display = `${s}: $${price.toFixed(2)} (${direction} ${Math.abs(change).toFixed(2)}, ${Math.abs(percent).toFixed(2)}%)`;
        const spoken = `${s} is trading at ${price.toFixed(2)} dollars, ${direction} by ${Math.abs(change).toFixed(2)} dollars, ${Math.abs(percent).toFixed(2)} percent.`;
        return { display, spoken };
      }
    }

    return null;
  } catch (e) {
    return null;
  }
}

// CURRENCY conversion: exchangerate.host primary, AlphaVantage fallback
async function convertCurrency(amount = 1, from = "USD", to = "INR") {
  try {
    const amt = Number(amount) || 1;
    const base = from.toUpperCase();
    const target = to.toUpperCase();

    try {
      const p = await fetchJson(`https://api.exchangerate.host/convert?from=${encodeURIComponent(base)}&to=${encodeURIComponent(target)}&amount=${encodeURIComponent(amt)}`);
      if (p && typeof p.result !== "undefined") {
        return `${amt} ${base} ≈ ${Number(p.result).toFixed(2)} ${target}.`;
      }
    } catch (e) {
      // fallback
    }

    if (ALPHA_VANTAGE_API_KEY) {
      const av = await fetchJson(
        `https://www.alphavantage.co/query?function=CURRENCY_EXCHANGE_RATE&from_currency=${encodeURIComponent(base)}&to_currency=${encodeURIComponent(target)}&apikey=${ALPHA_VANTAGE_API_KEY}`
      );
      const rateObj = av?.["Realtime Currency Exchange Rate"];
      if (rateObj && rateObj["5. Exchange Rate"]) {
        const rate = parseFloat(rateObj["5. Exchange Rate"]);
        return `${amt} ${base} ≈ ${(amt * rate).toFixed(2)} ${target}.`;
      }
    }

    return null;
  } catch (e) {
    return null;
  }
}

// Joke fetch
async function fetchJoke() {
  try {
    const j = await fetchJson("https://v2.jokeapi.dev/joke/Any?safe-mode");
    if (!j) return "I couldn't fetch a joke right now.";
    return j.type === "single" ? j.joke : `${j.setup} ... ${j.delivery}`;
  } catch (e) {
    return "I couldn't fetch a joke right now.";
  }
}

// -------------------- Intent Handler --------------------
async function handleIntent(rawMsg, conversation = []) {
  const message = String(rawMsg || "").toLowerCase().trim();

  // 🕒 SMART GLOBAL TIME LOGIC (fixed for all international + future time cases)
if (message.includes("time")) {
  try {
    // Normalize message for pattern extraction
    const cleanMsg = message.toLowerCase();

    // Detect offset like "in 10 minutes" or "in 2 hours"
    const offsetMatch = cleanMsg.match(/in\s+(\d+)\s*(minute|minutes|hour|hours)/i);
    const offsetValue = offsetMatch ? parseInt(offsetMatch[1]) : 0;
    const offsetUnit = offsetMatch ? offsetMatch[2] : null;

    // Detect location name - now supports both "in Tokyo" and "Tokyo time"
    let location = null;
    const inLocationMatch = cleanMsg.match(/in\s+([\w\s]+)(?=$|[?.])/i);
    const standaloneCityMatch = cleanMsg.match(/time\s+(?:of|for|at)?\s*([\w\s]+)(?=$|[?.])/i);

    if (inLocationMatch && !offsetMatch) {
      location = inLocationMatch[1].trim();
    } else if (!inLocationMatch && standaloneCityMatch) {
      location = standaloneCityMatch[1].trim();
    }

    // If a specific city or country is mentioned
    if (location) {
      // 🌍 Use Geoapify to get coordinates
      const geoResp = await fetch(
        `https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(location)}&apiKey=${GEOAPIFY_API_KEY}`
      );
      const geoData = await geoResp.json();

      if (!geoData.features || geoData.features.length === 0) {
        return `I couldn't find the timezone for ${location}.`;
      }

      const { lat, lon, formatted } = geoData.features[0].properties;

      // 🕓 Fetch timezone-aware time using TimeAPI
      const timeResp = await fetch(
        `https://timeapi.io/api/Time/current/coordinate?latitude=${lat}&longitude=${lon}`
      );
      const timeData = await timeResp.json();

      if (!timeData.dateTime) {
        return `Sorry, I couldn't get the current time in ${formatted || location}.`;
      }

      let cityTime = new Date(timeData.dateTime);

      // Add offset if asked (e.g., "in 10 minutes")
      if (offsetValue > 0) {
        if (offsetUnit.startsWith("minute")) {
          cityTime.setMinutes(cityTime.getMinutes() + offsetValue);
        } else if (offsetUnit.startsWith("hour")) {
          cityTime.setHours(cityTime.getHours() + offsetValue);
        }
      }

      const timeStr = cityTime.toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
      });

      return offsetValue > 0
        ? `In ${offsetValue} ${offsetUnit}, the time in ${formatted || location} will be ${timeStr}.`
        : `The current time in ${formatted || location} is ${timeStr}.`;
    }

    // ⏰ If no location, show local device time
    const now = new Date();
    if (offsetValue > 0) {
      if (offsetUnit?.startsWith("minute")) {
        now.setMinutes(now.getMinutes() + offsetValue);
      } else if (offsetUnit?.startsWith("hour")) {
        now.setHours(now.getHours() + offsetValue);
      }
    }

    const localTime = now.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
    });

    return offsetValue > 0
      ? `In ${offsetValue} ${offsetUnit}, the time will be ${localTime}.`
      : `The current time is ${localTime}.`;
  } catch (error) {
    console.error("Time intent error:", error);
    return `I couldn't get the current time right now.`;
  }
}

  // 🌦️ SMART WEATHER (Accurate City + Country Detection + Forecast)
if (message.includes("weather") || message.includes("forecast")) {
  try {
    const cleanMsg = message.toLowerCase();

    const cityMatches = cleanMsg.match(/in\s+([\w\s,]+?)(?=$|[?.!])/i);
    if (!cityMatches) {
      return "Please tell me a city name — for example, 'weather in Paris' or 'forecast for Tokyo'.";
    }

    const rawQuery = cityMatches[1].trim();
    const daysMatch = cleanMsg.match(/next\s*(\d+)\s*(day|days)/i);
    const daysRequested = daysMatch ? Math.min(parseInt(daysMatch[1]), 5) : 0;

    const cities = rawQuery
      .split(/\s*(?:,|and)\s*/)
      .map((c) => c.trim())
      .filter(Boolean);

    let results = [];

    for (const query of cities) {
      // 🔎 Enhanced geocoding with better matching
      const geoResp = await fetch(
        `https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(query)}&limit=5&apiKey=${GEOAPIFY_API_KEY}`
      );
      const geoData = await geoResp.json();

      if (!geoData.features || geoData.features.length === 0) {
        results.push(`I couldn’t find any location called ${query}.`);
        continue;
      }

      // 🎯 Try to find best match
      let best = geoData.features.find(
        (f) =>
          f.properties.rank.confidence > 0.8 ||
          (query.includes(f.properties.country?.toLowerCase()) ||
            query.includes(f.properties.state?.toLowerCase()))
      );

      if (!best) best = geoData.features[0]; // fallback

      const { lat, lon, city, country } = best.properties;
      const isUS = country === "United States";
      const units = isUS ? "imperial" : "metric";
      const tempUnit = isUS ? "°F" : "°C";

      // 🧠 Determine display name
      const displayName = `${city || query}, ${country || ""}`.trim();

      // 🌦️ Fetch forecast or current weather
      if (daysRequested > 0) {
        const forecastResp = await fetch(
          `https://api.openweathermap.org/data/2.5/forecast?lat=${lat}&lon=${lon}&units=${units}&appid=${OPENWEATHER_API_KEY}`
        );
        const forecastData = await forecastResp.json();

        if (!forecastData.list) {
          results.push(`Sorry, I couldn’t get the forecast for ${displayName}.`);
          continue;
        }

        const grouped = {};
        forecastData.list.forEach((item) => {
          const date = item.dt_txt.split(" ")[0];
          if (!grouped[date]) grouped[date] = [];
          grouped[date].push(item);
        });

        const summaries = Object.keys(grouped)
          .slice(0, daysRequested)
          .map((date) => {
            const entries = grouped[date];
            const temps = entries.map((e) => e.main.temp);
            const avgTemp = temps.reduce((a, b) => a + b, 0) / temps.length;
            const weather = entries[Math.floor(entries.length / 2)].weather[0].description;
            const day = new Date(date).toLocaleDateString("en-US", { weekday: "long" });
            return `${day}: ${weather}, around ${avgTemp.toFixed(1)}${tempUnit}`;
          })
          .join(". ");

        results.push(`Here’s the ${daysRequested}-day forecast for ${displayName}: ${summaries}.`);
      } else {
        const weatherResp = await fetch(
          `https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&units=${units}&appid=${OPENWEATHER_API_KEY}`
        );
        const weatherData = await weatherResp.json();

        if (weatherData.cod !== 200) {
          results.push(`Weather error for ${displayName}: ${weatherData.message}`);
          continue;
        }

        const condition = weatherData.weather[0].description;
        const temp = weatherData.main.temp.toFixed(1);
        const feelsLike = weatherData.main.feels_like.toFixed(1);

        results.push(
          `The current weather in ${displayName} is ${condition}, ${temp}${tempUnit}, feels like ${feelsLike}${tempUnit}.`
        );
      }
    }

    return results.join(" ");
  } catch (err) {
    console.error("Weather error:", err);
    return `I couldn’t fetch weather information right now.`;
  }
}
    

  // 🗞️ SMART GLOBAL NEWS HANDLER
if (message.includes("news") || message.includes("headline")) {
  try {
    const countryMap = {
      us: "United States",
      india: "in",
      japan: "jp",
      uk: "gb",
      canada: "ca",
      australia: "au",
      france: "fr",
      germany: "de",
      china: "cn",
      italy: "it",
      spain: "es",
      brazil: "br",
    };

    // Extract keywords and optional country
    const countryMatch = Object.keys(countryMap).find((key) =>
      message.toLowerCase().includes(key)
    );

    const countryCode = countryMatch ? countryMap[countryMatch] : "us";

    // Try to detect topic (e.g., "AI", "sports", "government shutdown")
    const topicMatch = message
      .replace(/.*news (about|on|for)?/i, "")
      .trim()
      .replace(/[?.]/g, "");
    const queryTopic =
      topicMatch && topicMatch.length > 2 ? topicMatch : "latest";

    const endpoint = topicMatch
      ? `https://newsapi.org/v2/everything?q=${encodeURIComponent(queryTopic)}&language=en&pageSize=5&apiKey=${NEWS_API_KEY}`
      : `https://newsapi.org/v2/top-headlines?country=${countryCode}&pageSize=5&apiKey=${NEWS_API_KEY}`;

    const resp = await fetch(endpoint);
    const data = await resp.json();

    if (!data.articles || data.articles.length === 0) {
      return `I couldn’t find any recent headlines${topicMatch ? ` about ${queryTopic}` : ""}.`;
    }

    const headlines = data.articles
      .slice(0, 5)
      .map((a, i) => `${i + 1}. ${a.title}`)
      .join(" ");

    return topicMatch
      ? `Here are the latest news articles about ${queryTopic}: ${headlines}`
      : `Here are the top headlines for ${countryMap[countryMatch] || "the US"}: ${headlines}`;
  } catch (err) {
    console.error("News fetch error:", err);
    return "Sorry, I couldn’t fetch the latest news right now.";
  }
}

  // STOCK
  if (/\b(stock|share price|price of|ticker|share)\b/.test(message) || /\$\w{1,5}\b/.test(message)) {
    try {
      const companyMap = { tesla: "TSLA", apple: "AAPL", google: "GOOGL", amazon: "AMZN", microsoft: "MSFT", nvidia: "NVDA", meta: "META", netflix: "NFLX" };
      let symbol = null;
      for (const name of Object.keys(companyMap)) {
        if (message.includes(name)) {
          symbol = companyMap[name];
          break;
        }
      }
      if (!symbol) {
        const dollarMatch = message.match(/\$([A-Za-z]{1,5})\b/);
        if (dollarMatch) symbol = dollarMatch[1].toUpperCase();
      }
      if (!symbol) {
        const words = message.match(/\b([A-Za-z]{2,5})\b/g);
        if (words) {
          for (const w of words) {
            if (/^[A-Za-z]{2,5}$/.test(w)) {
              // choose the first plausible ticker
              symbol = w.toUpperCase();
              break;
            }
          }
        }
      }
      if (!symbol) return "Which stock would you like? For example: 'stock of Tesla' or 'price of AAPL'.";
      const stock = await fetchStock(symbol);
      if (!stock) return `I couldn't fetch live stock data for ${symbol} right now. Try again in a minute.`;
      return stock.display;
    } catch (e) {
      return "Stock fetch error.";
    }
  }

  // CURRENCY
  if (message.includes("convert") || message.includes("how much") || /(?:usd|eur|inr|rupee|dollar|euro|yen|pound)/i.test(message)) {
    try {
      let m = message.match(/convert\s+(\d+(?:\.\d+)?)\s*([A-Za-z]{3})\s*(?:to|in|into)\s*([A-Za-z]{3})/i);
      if (!m) {
        const mAmtName = message.match(/(\d+(?:\.\d+)?)\s*(dollars?|rupees?|euros?|yen|pounds?|pesos?|francs?|yuan|dirhams?)/i);
        const mToName = message.match(/(?:in|to|into)\s*(dollars?|rupees?|euros?|yen|pounds?|pesos?|francs?|yuan|dirhams?)/i);
        if (mAmtName) {
          const amt = mAmtName[1];
          const fromName = mAmtName[2];
          const toName = mToName ? mToName[1] : null;
          if (toName) m = [null, amt, fromName, toName];
        }
      }
      if (!m) m = message.match(/(\d+(?:\.\d+)?)\s*([A-Za-z]{3})\s*(?:to|in|into)\s*([A-Za-z]{3})/i);
      if (!m) {
        const mm = message.match(/([A-Za-z]{3})\s*(?:to|in|into)\s*([A-Za-z]{3})/i);
        if (mm) m = [null, 1, mm[1], mm[2]];
      }
      if (!m) return "Please say e.g. 'convert 10 USD to EUR' or 'how much is 10 dollars in rupees'.";

      const amount = Number(m[1]) || 1;
      let rawFrom = (m[2] || "").toLowerCase();
      let rawTo = (m[3] || "").toLowerCase();
      rawFrom = rawFrom.replace(/s$/, "");
      rawTo = rawTo.replace(/s$/, "");
      const currencyMap = {
        dollar: "USD", dollars: "USD", usd: "USD",
        rupee: "INR", rupees: "INR", inr: "INR",
        euro: "EUR", euros: "EUR", eur: "EUR",
        yen: "JPY", jpy: "JPY",
        pound: "GBP", gbp: "GBP",
        aud: "AUD", cad: "CAD", cny: "CNY",
      };
      const from = (currencyMap[rawFrom] || (rawFrom.length === 3 ? rawFrom.toUpperCase() : "USD"));
      const to = (currencyMap[rawTo] || (rawTo.length === 3 ? rawTo.toUpperCase() : "INR"));
      const conv = await convertCurrency(amount, from, to);
      if (!conv) return "I couldn't retrieve currency rates right now.";
      return conv;
    } catch (e) {
      return "Currency fetch error.";
    }
  }

  // JOKE
  if (/\bjoke\b/.test(message)) {
    const j = await fetchJoke();
    return j;
  }

  // fallback to OpenAI if available
  if (OPENAI_API_KEY) {
    try {
      const chatRes = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [
            { role: "system", content: "You are Eko, a friendly AI voice assistant." },
            ...conversation,
            { role: "user", content: rawMsg },
          ],
          max_tokens: 600,
        }),
      });
      const chatJson = await chatRes.json();
      const ai = chatJson?.choices?.[0]?.message?.content;
      if (ai) return ai;
    } catch (e) {
      // ignore
    }
  }

  return "Sorry, I couldn't handle that. Try asking for weather, time, news, stock, or currency conversions.";
}

// -------------------- COMPONENT --------------------
export default function EchoAssistant() {
  // UI state
  const [isRecording, setIsRecording] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [hasSpoken, setHasSpoken] = useState(false);
  const [statusMessage, setStatusMessage] = useState("Tap to start");
  const [responseText, setResponseText] = useState("");
  const [conversation, setConversation] = useState([]);

  // animations & refs
  const recordingRef = useRef(null);
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const spinnerFade = useRef(new Animated.Value(1)).current;
  const glowAnim = useRef(new Animated.Value(0)).current;
  const responseOpacity = useRef(new Animated.Value(1)).current;

  // inactivity & restore
  const inactivityTimerRef = useRef(null);
  const [hasFadedOut, setHasFadedOut] = useState(false);
  const [lastResponse, setLastResponse] = useState(null);
  const [isRestoredPlaying, setIsRestoredPlaying] = useState(false);

  // load last response + start glow
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(glowAnim, { toValue: 1, duration: 5000, easing: Easing.inOut(Easing.ease), useNativeDriver: false }),
        Animated.timing(glowAnim, { toValue: 0, duration: 5000, easing: Easing.inOut(Easing.ease), useNativeDriver: false }),
      ])
    ).start();

    (async () => {
      try {
        const raw = await SecureStore.getItemAsync(LAST_RESPONSE_KEY);
        if (raw) setLastResponse(JSON.parse(raw));
      } catch (e) {}
    })();

    return () => {
      if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    };
  }, []);

  const glowColor = glowAnim.interpolate({ inputRange: [0, 1], outputRange: ["#00FFB9", "#9A5EFF"] });

  // spinner fade animation
  const startFadeAnim = () => {
    fadeAnim.setValue(0);
    Animated.loop(
      Animated.sequence([
        Animated.timing(fadeAnim, { toValue: 1, duration: 800, useNativeDriver: true }),
        Animated.timing(fadeAnim, { toValue: 0, duration: 800, useNativeDriver: true }),
      ])
    ).start();
  };
  const stopFadeAnim = (smooth = false) => {
    if (smooth) {
      Animated.timing(spinnerFade, { toValue: 0, duration: 400, useNativeDriver: true }).start(() => spinnerFade.setValue(1));
    }
    fadeAnim.stopAnimation();
  };

  // inactivity timer (fade response after INACTIVITY_MS)
  const resetInactivityTimer = () => {
    if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    responseOpacity.setValue(1);
    setHasFadedOut(false);
    inactivityTimerRef.current = setTimeout(() => {
      Animated.timing(responseOpacity, { toValue: 0, duration: FADE_DURATION_MS, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(() => {
        setHasFadedOut(true);
      });
    }, INACTIVITY_MS);
  };

  const clearInactivityTimer = () => {
    if (inactivityTimerRef.current) {
      clearTimeout(inactivityTimerRef.current);
      inactivityTimerRef.current = null;
    }
    responseOpacity.setValue(1);
    setHasFadedOut(false);
  };

  // RECORDING FLOW
  const startRecording = async () => {
    try {
      setResponseText("");
      setHasSpoken(false);
      setIsSpeaking(false);
      stopFadeAnim(true);
      setStatusMessage("🎙️ Listening...");
      startFadeAnim();

      const perm = await Audio.requestPermissionsAsync();
      if (!perm.granted && perm.status !== "granted") {
        setStatusMessage("❌ Microphone permission denied");
        return;
      }
      await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
      const { recording } = await Audio.Recording.createAsync(Audio.RecordingOptionsPresets.HIGH_QUALITY);
      recordingRef.current = recording;
      setIsRecording(true);
    } catch (e) {
      console.error("startRecording error", e);
      setStatusMessage("❌ Failed to start recording");
    }
  };

  const stopRecording = async () => {
    setStatusMessage("⏹️ Stopping...");
    stopFadeAnim(true);
    try {
      const recording = recordingRef.current;
      if (!recording) return;
      await recording.stopAndUnloadAsync();
      setIsRecording(false);
      const uri = recording.getURI();
      setStatusMessage("📤 Uploading...");
      await processAudio(uri);
    } catch (e) {
      console.error("stopRecording error", e);
      setStatusMessage("❌ Failed to stop recording");
    }
  };

  // Upload -> AssemblyAI -> Poll -> handleIntent
  const processAudio = async (uri) => {
    try {
      const uploadRes = await FileSystem.uploadAsync("https://api.assemblyai.com/v2/upload", uri, {
        httpMethod: "POST",
        uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        headers: { authorization: ASSEMBLYAI_API_KEY },
      });
      if (!uploadRes.body || !uploadRes.body.startsWith("{")) {
        setStatusMessage("❌ Upload error");
        return;
      }
      const uploadJson = JSON.parse(uploadRes.body);
      const audioUrl = uploadJson.upload_url;
      if (!audioUrl) {
        setStatusMessage("❌ Upload failed");
        return;
      }

      setStatusMessage("🧠 Transcribing...");
      const tReq = await fetch("https://api.assemblyai.com/v2/transcript", {
        method: "POST",
        headers: { authorization: ASSEMBLYAI_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ audio_url: audioUrl }),
      });
      const job = await tReq.json();
      if (!job?.id) {
        setStatusMessage("❌ Transcription request failed");
        return;
      }

      // Poll for transcript
      let transcript = null;
      while (true) {
        const poll = await fetch(`https://api.assemblyai.com/v2/transcript/${job.id}`, { headers: { authorization: ASSEMBLYAI_API_KEY } });
        const pj = await poll.json();
        if (pj.status === "completed") {
          transcript = pj;
          break;
        }
        if (pj.status === "error") {
          setStatusMessage("❌ Transcription error");
          return;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }

      const userMessage = (transcript.text || "").trim();
      if (!userMessage) {
        setResponseText("You didn’t say anything. How can I help?");
        await speakResponse("You didn’t say anything. How can I help?");
        return;
      }

      setConversation((p) => [...p, { role: "user", content: userMessage }]);
      setStatusMessage("💭 Thinking...");

      // handle intent
      const result = await handleIntent(userMessage, conversation);
      const display = typeof result === "string" ? result : (result.display || JSON.stringify(result));
      const spoken = typeof result === "string" ? result : (result.spoken || result.display || JSON.stringify(result));

      setResponseText(display);
      setStatusMessage("🔊 Speaking...");
      setHasSpoken(true);

      // persist last response
      const lr = { text: display, timestamp: Date.now() };
      setLastResponse(lr);
      try { await SecureStore.setItemAsync(LAST_RESPONSE_KEY, JSON.stringify(lr)); } catch (e) {}

      // reset inactivity & speak
      resetInactivityTimer();
      await speakResponse(spoken);
    } catch (e) {
      console.error("processAudio error", e);
      setStatusMessage("❌ Failed processing audio");
    }
  };

  // TTS
  const speakResponse = async (text) => {
    try {
      try { Speech.stop(); } catch {}
      const cleaned = cleanForSpeech(text);
      setIsSpeaking(true);
      setStatusMessage("🔊 Speaking...");
      setHasSpoken(true);

      Speech.speak(cleaned, {
        language: "en",
        pitch: 1.0,
        rate: 1.0,
        onDone: () => {
          // Immediately clear status so "Done" disappears
          setIsSpeaking(false);
          setStatusMessage("");
          // keep response visible for INACTIVITY_MS then fade
          resetInactivityTimer();
        },
        onError: (e) => {
          console.error("Speech error", e);
          setIsSpeaking(false);
          setStatusMessage("");
          resetInactivityTimer();
        },
      });
    } catch (e) {
      console.error("speakResponse top error", e);
      setIsSpeaking(false);
      setStatusMessage("");
    }
  };

  const stopSpeech = () => {
    try { Speech.stop(); } catch {}
    setIsSpeaking(false);
    setStatusMessage("");
    resetInactivityTimer();
  };

  const replayLatest = async () => {
    if (!responseText || hasFadedOut) return; // only replay when visible (not faded)
    setStatusMessage("🔊 Replaying...");
    await speakResponse(responseText);
  };

  // RESTORE last response
  const restoreLastResponse = async () => {
    if (!lastResponse?.text) return;
    setResponseText(lastResponse.text);
    setHasFadedOut(false);
    responseOpacity.setValue(1);
    resetInactivityTimer();
  };

  const playRestored = async () => {
    if (!lastResponse?.text) return;
    setIsRestoredPlaying(true);
    await speakResponse(lastResponse.text);
    setIsRestoredPlaying(false);
  };

  const pauseRestored = () => {
    try { Speech.stop(); } catch {}
    setIsRestoredPlaying(false);
    setIsSpeaking(false);
    setStatusMessage("");
    resetInactivityTimer();
  };

  // Main button handler
  const onMainPress = async () => {
    if (isRecording) {
      await stopRecording();
      return;
    }
    // new listen
    setResponseText("");
    setIsRestoredPlaying(false);
    setHasSpoken(false);
    setIsSpeaking(false);
    clearInactivityTimer();
    setStatusMessage("Tap to start");
    await startRecording();
  };

  const effectiveStatusText = isSpeaking ? `Speaking...` : statusMessage;

  // RENDER
  return (
    <View style={styles.container}>
      <Animated.Text style={[styles.title, { color: glowColor }]}>Eko</Animated.Text>
      <Text style={styles.subtitle}>Your AI Voice Assistant</Text>

      <LinearGradient colors={["#00FFB9", "#7B2FF7", "#00FFB9"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.glowBorder}>
        <TouchableOpacity style={[styles.button, isRecording ? { backgroundColor: "#ff4d4d" } : null]} onPress={onMainPress}>
          <Text style={styles.buttonText}>{isRecording ? "Stop Listening" : "Start Listening"}</Text>
        </TouchableOpacity>
      </LinearGradient>

      {/* Restore link shown under Start Listening when response has faded and lastResponse exists */}
      {hasFadedOut && lastResponse?.text ? (
        <TouchableOpacity onPress={restoreLastResponse} style={styles.restoreLink}>
          <Text style={styles.restoreText}>🔁 Restore Last Response</Text>
        </TouchableOpacity>
      ) : null}

      <View style={{ marginTop: 20, alignItems: "center" }}>
        {(isSpeaking || isRecording) && (
          <Animated.View style={{ opacity: Animated.multiply(fadeAnim, spinnerFade) }}>
            <ActivityIndicator size="large" color="#00FFB9" />
          </Animated.View>
        )}
        <Text style={styles.status}>{effectiveStatusText}</Text>
      </View>

      {/* Response box (fades after inactivity) */}
      {responseText ? (
        <Animated.View style={[styles.responseBox, { opacity: responseOpacity }]}>
          <ScrollView>
            <Text style={styles.responseText}>{responseText}</Text>
          </ScrollView>
        </Animated.View>
      ) : null}

      {/* Controls: Stop visible while speaking; Replay visible only when a response is visible (not faded) */}
      <View style={{ marginTop: 18 }}>
        {isSpeaking ? (
          <TouchableOpacity style={[styles.controlButton, { backgroundColor: "#ff8c00" }]} onPress={stopSpeech}>
            <Text style={styles.controlText}>Stop</Text>
          </TouchableOpacity>
        ) : hasSpoken && !hasFadedOut ? (
          <TouchableOpacity style={[styles.controlButton, { backgroundColor: "#00C851" }]} onPress={replayLatest}>
            <Text style={styles.controlText}>Replay</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Inline restored play/pause shown only when response faded out and lastResponse exists */}
      {!responseText && hasFadedOut && lastResponse?.text ? (
        <View style={{ marginTop: 12 }}>
          {!isRestoredPlaying ? (
            <TouchableOpacity style={styles.inlineButton} onPress={playRestored}>
              <Text style={styles.inlineButtonText}>▶ Play restored</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={styles.inlineButton} onPress={pauseRestored}>
              <Text style={styles.inlineButtonText}>⏸ Pause</Text>
            </TouchableOpacity>
          )}
        </View>
      ) : null}
    </View>
  );
}

// -------------------- STYLES --------------------
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#000", alignItems: "center", justifyContent: "center", padding: 20 },
  title: { fontSize: 48, fontWeight: "bold", textShadowColor: "#00FFB9", textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 12 },
  subtitle: { fontSize: 16, color: "#9effd6", marginBottom: 24, letterSpacing: 1 },
  glowBorder: { borderRadius: 50, padding: 3 },
  button: { backgroundColor: "#111", paddingVertical: 18, paddingHorizontal: 36, borderRadius: 50, borderWidth: 2, borderColor: "transparent" },
  buttonText: { color: "#fff", fontWeight: "bold", fontSize: 18 },
  status: { color: "#fff", marginTop: 10, fontSize: 16 },
  responseBox: { marginTop: 24, maxHeight: 260, width: "100%", borderRadius: 12, backgroundColor: "#111", padding: 18 },
  responseText: { color: "#fff", fontSize: 16, lineHeight: 22 },
  controlButton: { paddingVertical: 12, paddingHorizontal: 28, borderRadius: 30 },
  controlText: { color: "#fff", fontWeight: "bold", fontSize: 16 },
  restoreLink: { marginTop: 12 },
  restoreText: { color: "#9effd6", textDecorationLine: "underline", fontWeight: "600" },
  inlineButton: { marginTop: 8, backgroundColor: "#222", padding: 10, borderRadius: 8 },
  inlineButtonText: { color: "#fff" },
});
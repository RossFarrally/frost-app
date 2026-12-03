const elements = {
  body: document.body,
  particles: document.getElementById("frost-particles"),
  form: document.getElementById("location-form"),
  postcodeInput: document.getElementById("postcode-input"),
  departureInput: document.getElementById("departure-input"),
  checkBtn: document.getElementById("check-btn"),
  statusMessage: document.getElementById("status-message"),
  locationBadge: document.getElementById("location-badge"),
  verdictWindow: document.getElementById("verdict-window"),
  verdictIcon: document.getElementById("verdict-icon"),
  verdictTitle: document.getElementById("verdict-title"),
  verdictSubtitle: document.getElementById("verdict-subtitle"),
  verdictReason: document.getElementById("verdict-reason"),
  metricTemp: document.getElementById("metric-temp"),
  metricDew: document.getElementById("metric-dew"),
  metricCloud: document.getElementById("metric-cloud"),
  metricWind: document.getElementById("metric-wind"),
  demoButtons: document.querySelectorAll(".demo-btn")
};

let lastLiveResult = null;

function createParticles() {
  const count = 26;
  for (let i = 0; i < count; i += 1) {
    const dot = document.createElement("span");
    dot.className = "particle";
    const size = (Math.random() * 4 + 2.5).toFixed(1);
    dot.style.width = `${size}px`;
    dot.style.height = `${size}px`;
    dot.style.left = `${(Math.random() * 100).toFixed(2)}%`;
    dot.style.animationDuration = `${(Math.random() * 6 + 6).toFixed(2)}s`;
    dot.style.animationDelay = `${(Math.random() * -12).toFixed(2)}s`;
    elements.particles.appendChild(dot);
  }
}

function saveSettings(postcode, departure) {
  try {
    localStorage.setItem("frostcheck_postcode", postcode);
    localStorage.setItem("frostcheck_departure", departure);
  } catch (err) {
    /* Ignore storage errors on restricted browsers */
  }
}

function loadSettings() {
  try {
    return {
      postcode: localStorage.getItem("frostcheck_postcode") || "",
      departure: localStorage.getItem("frostcheck_departure") || "07:30"
    };
  } catch (err) {
    return { postcode: "", departure: "07:30" };
  }
}

function formatDateYMD(dateObj) {
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, "0");
  const day = String(dateObj.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getTargetWindow(departureTime) {
  const parts = departureTime.split(":");
  const depHour = parseInt(parts[0], 10);
  const depMin = parseInt(parts[1], 10);

  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const depMinutes = depHour * 60 + depMin;

  const targetMorning = new Date(now);
  let labelPrefix = "This Morning";

  if (nowMinutes >= depMinutes) {
    targetMorning.setDate(targetMorning.getDate() + 1);
    labelPrefix = "Tomorrow Morning";
  }

  const prevEvening = new Date(targetMorning);
  prevEvening.setDate(prevEvening.getDate() - 1);

  const endHour = Math.min(23, depMin > 0 ? depHour + 1 : depHour);
  const startStr = `${formatDateYMD(prevEvening)}T18:00`;
  const endStr = `${formatDateYMD(targetMorning)}T${String(endHour).padStart(2, "0")}:00`;

  return {
    startStr,
    endStr,
    windowLabel: `${labelPrefix} · By ${departureTime}`
  };
}

async function lookupUKPostcode(rawInput) {
  const cleaned = rawInput.trim().toUpperCase().replace(/\s+/g, "");
  if (!cleaned) {
    throw new Error("Please enter a UK postcode.");
  }

  let response = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(cleaned)}`);
  if (response.ok) {
    const data = await response.json();
    if (data.result) {
      return {
        label: data.result.postcode,
        area: data.result.admin_district || data.result.country || "UK",
        lat: data.result.latitude,
        lon: data.result.longitude
      };
    }
  }

  /* Fall back to outward code (first half of postcode, e.g. SW1A) */
  response = await fetch(`https://api.postcodes.io/outcodes/${encodeURIComponent(cleaned)}`);
  if (response.ok) {
    const data = await response.json();
    if (data.result) {
      const area = Array.isArray(data.result.admin_district)
        ? data.result.admin_district[0]
        : "UK";
      return {
        label: data.result.outcode,
        area: area || "UK",
        lat: data.result.latitude,
        lon: data.result.longitude
      };
    }
  }

  throw new Error("Postcode not recognised. Please enter a valid UK postcode (e.g. M1 1AE).");
}

async function fetchWeather(lat, lon) {
  const url =
    `https://api.open-meteo.com/v1/forecast` +
    `?latitude=${lat}&longitude=${lon}` +
    `&hourly=temperature_2m,dew_point_2m,cloud_cover,wind_speed_10m,precipitation,weather_code` +
    `&wind_speed_unit=mph&timezone=Europe%2FLondon&past_days=1&forecast_days=2`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error("Could not reach the weather service. Please try again.");
  }
  return response.json();
}

function evaluateFrostRisk(weatherData, departureTime) {
  const hourly = weatherData.hourly;
  const windowInfo = getTargetWindow(departureTime);
  const hours = [];

  for (let i = 0; i < hourly.time.length; i += 1) {
    const timeStr = hourly.time[i];
    if (timeStr >= windowInfo.startStr && timeStr <= windowInfo.endStr) {
      hours.push({
        time: timeStr,
        clock: timeStr.slice(11, 16),
        temp: hourly.temperature_2m[i],
        dew: hourly.dew_point_2m[i],
        cloud: hourly.cloud_cover[i],
        wind: hourly.wind_speed_10m[i],
        precip: hourly.precipitation[i],
        code: hourly.weather_code[i]
      });
    }
  }

  if (hours.length === 0) {
    throw new Error("Forecast hours unavailable for that departure time.");
  }

  const frozenPrecipCodes = [48, 56, 57, 66, 67, 71, 73, 75, 77, 85, 86];

  let coldest = hours[0];
  let hadWetness = false;
  let definiteIceHour = null;
  let radiativeFrostHour = null;
  let borderlineHour = null;
  let triggerType = "";

  for (let i = 0; i < hours.length; i += 1) {
    const h = hours[i];
    const spread = h.temp - h.dew;

    if (h.temp < coldest.temp) {
      coldest = h;
    }

    if (h.precip > 0.1 || h.code === 45 || h.code === 48) {
      hadWetness = true;
    }

    const isFreezingFogOrSnow =
      frozenPrecipCodes.includes(h.code) || (h.code === 45 && h.temp <= 0.5);
    const isWetFreeze = hadWetness && h.temp <= 0.5;
    const isHardFreeze = h.temp <= 0.0 && spread <= 2.5;

    if (!definiteIceHour && (isFreezingFogOrSnow || isWetFreeze || isHardFreeze)) {
      definiteIceHour = h;
      if (isFreezingFogOrSnow) {
        triggerType = "freezing-fog";
      } else if (isWetFreeze) {
        triggerType = "wet-freeze";
      } else {
        triggerType = "hard-freeze";
      }
    }

    const isRadiativeFrost =
      h.temp <= 3.0 && spread <= 2.0 && h.cloud < 35 && h.wind < 7;

    if (!radiativeFrostHour && isRadiativeFrost) {
      radiativeFrostHour = h;
    }

    const isBorderline =
      h.temp <= 0.5 ||
      (h.temp <= 4.0 && spread <= 2.5 && h.cloud < 65 && h.wind < 10) ||
      (hadWetness && h.temp <= 2.0);

    if (!borderlineHour && isBorderline) {
      borderlineHour = h;
    }
  }

  let verdict = "no";
  let title = "NO";
  let subtitle = "All clear — no defrost expected";
  let icon = "🌙";
  let reason = `Temperatures stay mild enough (low of ${coldest.temp.toFixed(1)}°C) with conditions unlikely to freeze your windscreen.`;

  if (definiteIceHour) {
    verdict = "yes";
    title = "YES";
    subtitle = "Defrost needed — heavy ice likely";
    icon = "🧊";
    if (triggerType === "freezing-fog") {
      reason = `Freezing fog or wintry precipitation forecast around ${definiteIceHour.clock}, dropping to ${coldest.temp.toFixed(1)}°C. Allow extra time to clear thick ice.`;
    } else if (triggerType === "wet-freeze") {
      reason = `Evening moisture followed by freezing air (${coldest.temp.toFixed(1)}°C) from ${definiteIceHour.clock}. Standing water on glass is likely to freeze solid.`;
    } else {
      reason = `Air temperatures drop to ${coldest.temp.toFixed(1)}°C with moisture in the air from ${definiteIceHour.clock}. Expect a frozen windscreen.`;
    }
  } else if (radiativeFrostHour) {
    verdict = "yes";
    title = "YES";
    subtitle = "Defrost needed — frost likely";
    icon = "❄️";
    reason = `Clear skies (${Math.round(radiativeFrostHour.cloud)}% cloud) and calm winds (${Math.round(radiativeFrostHour.wind)} mph) from ${radiativeFrostHour.clock} allow glass to drop below freezing even near ${coldest.temp.toFixed(1)}°C.`;
  } else if (borderlineHour) {
    verdict = "borderline";
    title = "BORDERLINE";
    subtitle = "Allow 5 extra minutes just in case";
    icon = "🌫️";
    reason = `Temperatures dip to ${coldest.temp.toFixed(1)}°C around ${coldest.clock} with patchy cloud or light wind. Exposed cars could pick up light frost.`;
  } else if (coldest.temp <= 4.0 && coldest.cloud >= 80) {
    reason = `Chilly overnight (${coldest.temp.toFixed(1)}°C), but heavy cloud cover (${Math.round(coldest.cloud)}%) acts like a blanket and should stop frost forming.`;
  }

  /* Check for early-morning thaw before departure */
  const lastTwo = hours.slice(-2);
  const likelyThawing =
    verdict === "yes" &&
    lastTwo.length === 2 &&
    lastTwo.every((h) => h.temp > 3.0);

  if (likelyThawing) {
    verdict = "borderline";
    title = "BORDERLINE";
    subtitle = "Overnight frost likely thawing";
    icon = "🌤️";
    reason = `Frost may form overnight (low ${coldest.temp.toFixed(1)}°C), but temperatures rise above 3°C before ${departureTime}, so it should be melting by the time you leave.`;
  }

  return {
    verdict,
    title,
    subtitle,
    icon,
    reason,
    windowLabel: windowInfo.windowLabel,
    metrics: {
      temp: `${coldest.temp.toFixed(1)}°C`,
      dew: `${coldest.dew.toFixed(1)}°C`,
      cloud: `${Math.round(coldest.cloud)}%`,
      wind: `${Math.round(coldest.wind)} mph`
    }
  };
}

function renderResult(result, locationText) {
  elements.body.className = `theme-${result.verdict}`;
  elements.verdictWindow.textContent = result.windowLabel;
  elements.verdictIcon.textContent = result.icon;
  elements.verdictTitle.textContent = result.title;
  elements.verdictSubtitle.textContent = result.subtitle;
  elements.verdictReason.textContent = result.reason;
  elements.metricTemp.textContent = result.metrics.temp;
  elements.metricDew.textContent = result.metrics.dew;
  elements.metricCloud.textContent = result.metrics.cloud;
  elements.metricWind.textContent = result.metrics.wind;

  if (locationText) {
    elements.locationBadge.textContent = locationText;
  }
}

function setActiveDemoButton(mode) {
  elements.demoButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  });
}

const demoStates = {
  yes: {
    verdict: "yes",
    title: "YES",
    subtitle: "Defrost needed — frost likely",
    icon: "❄️",
    windowLabel: "Preview Mode · By 07:30",
    reason: "Clear skies (8% cloud) and calm winds (3 mph) from 02:00 allow glass to drop below freezing even near 1.2°C.",
    metrics: { temp: "1.2°C", dew: "0.4°C", cloud: "8%", wind: "3 mph" }
  },
  borderline: {
    verdict: "borderline",
    title: "BORDERLINE",
    subtitle: "Allow 5 extra minutes just in case",
    icon: "🌫️",
    windowLabel: "Preview Mode · By 07:30",
    reason: "Temperatures dip to 2.6°C around 05:00 with patchy cloud and a gentle breeze. Exposed windscreens could pick up light frost.",
    metrics: { temp: "2.6°C", dew: "1.3°C", cloud: "48%", wind: "6 mph" }
  },
  no: {
    verdict: "no",
    title: "NO",
    subtitle: "All clear — no defrost expected",
    icon: "🌙",
    windowLabel: "Preview Mode · By 07:30",
    reason: "Overnight low stays at 6.4°C with heavy cloud cover (92%) acting as a blanket. No scraping needed.",
    metrics: { temp: "6.4°C", dew: "4.1°C", cloud: "92%", wind: "11 mph" }
  }
};

async function runLiveCheck(postcode, departure) {
  elements.statusMessage.textContent = "";
  elements.checkBtn.disabled = true;
  elements.checkBtn.textContent = "Checking forecast...";

  try {
    const location = await lookupUKPostcode(postcode);
    const weatherData = await fetchWeather(location.lat, location.lon);
    const result = evaluateFrostRisk(weatherData, departure);
    const locationText = `${location.label} · ${location.area}`;

    saveSettings(location.label, departure);
    elements.postcodeInput.value = location.label;

    lastLiveResult = { result, locationText };
    setActiveDemoButton("live");
    renderResult(result, locationText);
  } catch (error) {
    elements.statusMessage.textContent = error.message || "Something went wrong. Please try again.";
  } finally {
    elements.checkBtn.disabled = false;
    elements.checkBtn.textContent = "Check Frost Risk";
  }
}

elements.form.addEventListener("submit", (event) => {
  event.preventDefault();
  runLiveCheck(elements.postcodeInput.value, elements.departureInput.value);
});

elements.demoButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.mode;
    setActiveDemoButton(mode);

    if (mode === "live") {
      if (lastLiveResult) {
        renderResult(lastLiveResult.result, lastLiveResult.locationText);
      } else if (elements.postcodeInput.value.trim()) {
        runLiveCheck(elements.postcodeInput.value, elements.departureInput.value);
      } else {
        elements.statusMessage.textContent = "Enter a UK postcode above to load live data.";
      }
      return;
    }

    elements.statusMessage.textContent = "";
    renderResult(demoStates[mode], "Sample Forecast (Preview)");
  });
});

createParticles();

const saved = loadSettings();
elements.departureInput.value = saved.departure;
if (saved.postcode) {
  elements.postcodeInput.value = saved.postcode;
  runLiveCheck(saved.postcode, saved.departure);
}
if (
  "serviceWorker" in navigator &&
  (window.location.protocol === "https:" || window.location.hostname === "localhost")
) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      /* Registration is skipped if blocked by browser privacy settings */
    });
  });
}
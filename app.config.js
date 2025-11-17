import 'dotenv/config';

export default {
  expo: {
    name: " ",
    slug: "eko",
    version: "1.0.0",
    orientation: "portrait",
    scheme: "eko",
    userInterfaceStyle: "automatic",
    newArchEnabled: true,
    icon: "./assets/Eko Voice Assistant Logo.png",
    splash: {
      image: "./assets/Eko AI Voice Assistant Design.png",
      resizeMode: "contain",
      backgroundColor: "#000000",
    },
    assetBundlePatterns: ["**/*"],
    ios: {
      supportsTablet: true,
    },
    android: {
      adaptiveIcon: {
        foregroundImage: "./assets/Eko Voice Assistant Logo.png",
        backgroundColor: "#000000",
      },
      edgeToEdgeEnabled: true,
      predictiveBackGestureEnabled: false,
    },
    web: {
      output: "single",
      favicon: "./assets/Eko Voice Assistant Logo.png",
    },
    plugins: [
      [
        "expo-splash-screen",
        {
          image: "./assets/Eko AI Voice Assistant Design.png",
          imageWidth: 200,
          resizeMode: "contain",
          backgroundColor: "#000000",
          dark: {
            backgroundColor: "#000000",
          },
        },
      ],
      "expo-secure-store",
    ],
    extra: {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      ASSEMBLYAI_API_KEY: process.env.ASSEMBLYAI_API_KEY,
      OPENWEATHER_API_KEY: process.env.OPENWEATHER_API_KEY,
      NEWS_API_KEY: process.env.NEWS_API_KEY,
      ALPHA_VANTAGE_API_KEY: process.env.ALPHA_VANTAGE_API_KEY,
      GEOAPIFY_API_KEY: process.env.GEOAPIFY_API_KEY,
      eas: {
        projectId: "your-project-id-here",
      },
    },
  },
};
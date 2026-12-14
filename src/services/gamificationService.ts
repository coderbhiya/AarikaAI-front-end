import axiosInstance from "@/lib/axios";

export interface LeaderboardEntry {
  id: number;
  rank: number;
  isMe: boolean;
  consistencyScore: number;
  learningStreaks: number;
  User: {
    id: number;
    name: string;
    profilePicture: string | null;
  }
}

export const getLeaderboard = async (): Promise<{ top: LeaderboardEntry[]; me: LeaderboardEntry | null }> => {
  try {
    const response = await axiosInstance.get(`/api/gamification/leaderboard`);
    return { top: response.data.data || [], me: response.data.me || null };
  } catch (error) {
    console.error("Error fetching leaderboard:", error);
    throw error;
  }
};

export const pingStreak = async () => {
  try {
    const response = await axiosInstance.post(`/api/gamification/streak/ping`);
    return response.data;
  } catch (error) {
    console.error("Error pinging streak:", error);
    throw error;
  }
};

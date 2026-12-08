// Composio tool slugs, grouped by platform. Slugs are configuration, not
// contract: the mappings in `mappings/` decide the payload each step sends.
// Verify against Composio's toolkit listing before first live publish.
export const COMPOSIO_TOOLS = {
  facebook: {
    createPost: "FACEBOOK_CREATE_POST",
    createPhotoStory: "FACEBOOK_PUBLISH_PAGE_PHOTO_STORY",
    createReel: "FACEBOOK_PUBLISH_PAGE_REEL",
    // Verify against Composio's toolkit listing before first live sync.
    postInsights: "FACEBOOK_GET_POST_INSIGHTS",
  },
  instagram: {
    createContainer: "INSTAGRAM_POST_IG_USER_MEDIA",
    publish: "INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH",
    // Verify against Composio's toolkit listing before first live sync.
    mediaInsights: "INSTAGRAM_GET_IG_MEDIA_INSIGHTS",
  },
  linkedin: {
    createPost: "LINKEDIN_CREATE_LINKED_IN_POST",
  },
  x: {
    createPost: "TWITTER_CREATION_OF_A_POST",
  },
  threads: {
    createPost: "THREADS_CREATE_POST",
  },
  // Verify against Composio's toolkit listing before first live publish.
  youtube: {
    uploadVideo: "YOUTUBE_UPLOAD_VIDEO",
    // Verify against Composio's toolkit listing before first live sync.
    videoStatistics: "YOUTUBE_GET_VIDEO_STATISTICS",
  },
  // Verify against Composio's toolkit listing before first live publish.
  tiktok: {
    uploadVideo: "TIKTOK_UPLOAD_VIDEO",
    uploadPhotos: "TIKTOK_UPLOAD_PHOTOS",
  },
} as const;

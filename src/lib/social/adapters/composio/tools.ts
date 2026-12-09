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
    // Verify against Composio's toolkit listing before first live sync.
    pageInsights: "FACEBOOK_GET_PAGE_INSIGHTS",
    listComments: "FACEBOOK_GET_COMMENTS",
    replyComment: "FACEBOOK_CREATE_COMMENT",
    // Verify against Composio's toolkit listing before first live sync.
    listPosts: "FACEBOOK_GET_PAGE_POSTS",
  },
  instagram: {
    createContainer: "INSTAGRAM_POST_IG_USER_MEDIA",
    publish: "INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH",
    // Verify against Composio's toolkit listing before first live sync.
    mediaInsights: "INSTAGRAM_GET_IG_MEDIA_INSIGHTS",
    // Verify against Composio's toolkit listing before first live sync.
    userInsights: "INSTAGRAM_GET_USER_INSIGHTS",
    listComments: "INSTAGRAM_GET_IG_MEDIA_COMMENTS",
    replyComment: "INSTAGRAM_POST_IG_COMMENT_REPLIES",
    // Verify against Composio's toolkit listing before first live sync.
    listMedia: "INSTAGRAM_GET_IG_USER_MEDIA",
  },
  linkedin: {
    createPost: "LINKEDIN_CREATE_LINKED_IN_POST",
    // Verify against Composio's toolkit listing before first live sync.
    shareStats: "LINKEDIN_GET_SHARE_STATS",
  },
  x: {
    createPost: "TWITTER_CREATION_OF_A_POST",
    // Verify against Composio's toolkit listing before first live sync.
    postLookup: "TWITTER_POST_LOOKUP_BY_POST_ID",
    // Verify against Composio's toolkit listing before first live sync.
    userLookup: "TWITTER_GET_USER_BY_ID",
    listMentions: "TWITTER_GET_USER_MENTIONS",
    // Verify against Composio's toolkit listing before first live sync.
    listPosts: "TWITTER_GET_USER_TWEETS",
  },
  threads: {
    createPost: "THREADS_CREATE_POST",
    // Verify against Composio's toolkit listing before first live sync.
    postInsights: "THREADS_GET_POST_INSIGHTS",
    // Verify against Composio's toolkit listing before first live sync.
    userInsights: "THREADS_GET_USER_INSIGHTS",
    listMentions: "THREADS_LIST_MY_MENTIONS",
    replyMention: "THREADS_CREATE_REPLY",
    // Verify against Composio's toolkit listing before first live sync.
    listPosts: "THREADS_LIST_USER_THREADS",
  },
  // Verify against Composio's toolkit listing before first live publish.
  youtube: {
    uploadVideo: "YOUTUBE_UPLOAD_VIDEO",
    // Verify against Composio's toolkit listing before first live sync.
    videoStatistics: "YOUTUBE_GET_VIDEO_STATISTICS",
    // Verify against Composio's toolkit listing before first live sync.
    channelStatistics: "YOUTUBE_GET_CHANNEL_STATISTICS",
    // Verify against Composio's toolkit listing before first live sync.
    listVideos: "YOUTUBE_LIST_CHANNEL_VIDEOS",
  },
  // Verify against Composio's toolkit listing before first live publish.
  tiktok: {
    uploadVideo: "TIKTOK_UPLOAD_VIDEO",
    uploadPhotos: "TIKTOK_UPLOAD_PHOTOS",
    // Verify against Composio's toolkit listing before first live sync.
    queryVideos: "TIKTOK_QUERY_VIDEOS",
    // Verify against Composio's toolkit listing before first live sync.
    userInfo: "TIKTOK_GET_USER_INFO",
  },
} as const;

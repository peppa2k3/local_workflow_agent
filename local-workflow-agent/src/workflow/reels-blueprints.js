// Canonical v5 steps from the two verified Reels templates. No profile, URL or media defaults.
module.exports = {
  "direct": [
    {
      "action": "downloadVideo",
      "label": "Chuẩn bị và kiểm tra video",
      "url": "{{video_url}}",
      "directory": "{{thu_muc_tai}}",
      "quality": 1080,
      "downloadTimeoutMs": 1800000
    },
    {
      "action": "openUrl",
      "label": "Mở trang Reels",
      "url": "{{reels_url}}",
      "completion": {
        "locatorType": "role",
        "locator": "Tạo thước phim",
        "state": "enabled",
        "role": "button"
      },
      "navigationTimeoutMs": 60000
    },
    {
      "action": "upload",
      "label": "Chọn video và kiểm tra bản nháp",
      "locatorType": "role",
      "locator": "Tạo thước phim",
      "filePath": "{{download_file_path}}",
      "timeoutMs": 20000,
      "navigationTimeoutMs": 300000,
      "completion": {
        "locatorType": "role",
        "role": "button",
        "locator": "Tiếp",
        "state": "enabled",
        "mediaScope": "dialog",
        "allowPreview": true,
        "timeoutMs": 300000
      },
      "role": "button",
      "retry": {
        "attempts": 2,
        "delayMs": 800
      },
      "onError": "stop",
      "pageUrl": "{{reels_url}}",
      "publicationDesc": "{{ten_phim}}"
    },
    {
      "action": "type",
      "locatorType": "role",
      "locator": "Mô tả thước phim của bạn...",
      "text": "{{ten_phim}}",
      "clear": true,
      "role": "presentation",
      "label": "Nhập và kiểm tra mô tả",
      "bindMedia": true,
      "timeoutMs": 20000,
      "retry": {
        "attempts": 2,
        "delayMs": 800
      },
      "onError": "stop",
      "verifyText": true
    },
    {
      "action": "click",
      "label": "Chuyển bước và chờ Đăng",
      "locatorType": "role",
      "role": "button",
      "locator": "Tiếp",
      "timeoutMs": 20000,
      "completion": {
        "locatorType": "role",
        "role": "button",
        "locator": "Đăng",
        "state": "enabled",
        "timeoutMs": 90000
      },
      "bindMedia": true,
      "retry": {
        "attempts": 2,
        "delayMs": 800
      },
      "onError": "stop"
    },
    {
      "action": "click",
      "locatorType": "role",
      "role": "button",
      "locator": "Đăng",
      "timeoutMs": 180000,
      "label": "Đăng một lần và xác nhận liên kết Reels",
      "bindMedia": true,
      "retry": {
        "attempts": 2,
        "delayMs": 800
      },
      "onError": "stop",
      "sideEffect": "publish",
      "uploadStep": 3,
      "completion": {
        "locatorType": "css",
        "locator": "[role=\"alert\"] a[href*=\"/reel/\"], [role=\"status\"] a[href*=\"/reel/\"]",
        "state": "visible",
        "stage": "published",
        "reelLink": true,
        "timeoutMs": 120000
      }
    }
  ],
  "indirect": [
    {
      "action": "downloadVideo",
      "label": "Chuẩn bị và kiểm tra video",
      "url": "{{video_url}}",
      "directory": "{{thu_muc_tai}}",
      "quality": 1080,
      "downloadTimeoutMs": 1800000
    },
    {
      "action": "openUrl",
      "label": "Mở trang Reels",
      "url": "{{reels_url}}",
      "completion": {
        "locatorType": "role",
        "locator": "Tạo thước phim",
        "state": "enabled",
        "role": "button"
      },
      "navigationTimeoutMs": 60000
    },
    {
      "action": "click",
      "locatorType": "role",
      "role": "button",
      "locator": "Tạo thước phim",
      "timeoutMs": 20000,
      "label": "Mở hộp thoại tạo thước phim",
      "completion": {
        "locatorType": "role",
        "role": "button",
        "locator": "Tải video lên cho Thước phim",
        "state": "enabled"
      },
      "retry": {
        "attempts": 2,
        "delayMs": 800
      },
      "onError": "stop"
    },
    {
      "action": "upload",
      "label": "Chọn video và kiểm tra bản nháp",
      "locatorType": "role",
      "locator": "Tải video lên cho Thước phim",
      "filePath": "{{download_file_path}}",
      "timeoutMs": 20000,
      "navigationTimeoutMs": 300000,
      "completion": {
        "locatorType": "role",
        "role": "button",
        "locator": "Tiếp",
        "state": "enabled",
        "mediaScope": "dialog",
        "allowPreview": true,
        "timeoutMs": 300000
      },
      "role": "button",
      "retry": {
        "attempts": 2,
        "delayMs": 800
      },
      "onError": "stop",
      "pageUrl": "{{reels_url}}",
      "publicationDesc": "{{ten_phim}}"
    },
    {
      "action": "click",
      "locatorType": "role",
      "role": "button",
      "locator": "Tiếp",
      "timeoutMs": 20000,
      "label": "Chuyển bước và chờ Tiếp",
      "completion": {
        "locatorType": "role",
        "role": "button",
        "locator": "Tiếp",
        "replacement": true,
        "state": "enabled",
        "timeoutMs": 90000
      },
      "bindMedia": true,
      "retry": {
        "attempts": 2,
        "delayMs": 800
      },
      "onError": "stop"
    },
    {
      "action": "click",
      "locatorType": "role",
      "role": "button",
      "locator": "Tiếp",
      "timeoutMs": 20000,
      "label": "Chờ nút Đăng trước khi nhập mô tả",
      "completion": {
        "locatorType": "role",
        "role": "button",
        "locator": "Đăng",
        "state": "enabled",
        "timeoutMs": 90000
      },
      "bindMedia": true,
      "retry": {
        "attempts": 2,
        "delayMs": 800
      },
      "onError": "stop"
    },
    {
      "action": "type",
      "locatorType": "role",
      "locator": "Mô tả thước phim của bạn...",
      "text": "{{ten_phim}}",
      "clear": true,
      "role": "presentation",
      "label": "Nhập và kiểm tra mô tả",
      "bindMedia": true,
      "timeoutMs": 20000,
      "retry": {
        "attempts": 2,
        "delayMs": 800
      },
      "onError": "stop",
      "verifyText": true
    },
    {
      "action": "click",
      "locatorType": "role",
      "role": "button",
      "locator": "Đăng",
      "timeoutMs": 180000,
      "label": "Đăng một lần và xác nhận liên kết Reels",
      "bindMedia": true,
      "retry": {
        "attempts": 2,
        "delayMs": 800
      },
      "onError": "stop",
      "sideEffect": "publish",
      "uploadStep": 4,
      "completion": {
        "locatorType": "css",
        "locator": "[role=\"alert\"] a[href*=\"/reel/\"], [role=\"status\"] a[href*=\"/reel/\"]",
        "state": "visible",
        "stage": "published",
        "reelLink": true,
        "timeoutMs": 120000
      }
    }
  ]
};

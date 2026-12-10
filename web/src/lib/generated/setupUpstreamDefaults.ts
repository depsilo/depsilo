// Code generated from internal/ecosystem/defaults.go by make generate. DO NOT EDIT.

export const setupUpstreamDefaults = [
  {
    "key": "pypi",
    "upstreams": [
      {
        "name": "tuna",
        "url": "https://pypi.tuna.tsinghua.edu.cn",
        "priority": 10
      },
      {
        "name": "official",
        "url": "https://pypi.org",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "apt",
    "upstreams": [
      {
        "name": "tuna",
        "url": "https://mirrors.tuna.tsinghua.edu.cn",
        "priority": 10
      },
      {
        "name": "aliyun",
        "url": "https://mirrors.aliyun.com",
        "priority": 10
      },
      {
        "name": "debian",
        "url": "https://deb.debian.org",
        "priority": 10,
        "repos": [
          "debian",
          "debian-security"
        ],
        "official": true
      },
      {
        "name": "ubuntu",
        "url": "https://archive.ubuntu.com",
        "priority": 10,
        "repos": [
          "ubuntu"
        ],
        "official": true
      },
      {
        "name": "ubuntu-ports",
        "url": "https://ports.ubuntu.com",
        "priority": 10,
        "repos": [
          "ubuntu-ports"
        ],
        "official": true
      }
    ]
  },
  {
    "key": "npm",
    "upstreams": [
      {
        "name": "npmmirror",
        "url": "https://registry.npmmirror.com",
        "priority": 10
      },
      {
        "name": "official",
        "url": "https://registry.npmjs.org",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "go",
    "upstreams": [
      {
        "name": "goproxy-cn",
        "url": "https://goproxy.cn",
        "priority": 10
      },
      {
        "name": "official",
        "url": "https://proxy.golang.org",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "cargo",
    "upstreams": [
      {
        "name": "rsproxy",
        "url": "https://rsproxy.cn/index/",
        "priority": 10
      },
      {
        "name": "crates-io",
        "url": "https://index.crates.io",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "maven",
    "upstreams": [
      {
        "name": "aliyun",
        "url": "https://maven.aliyun.com/repository/public",
        "priority": 10
      },
      {
        "name": "central",
        "url": "https://repo.maven.apache.org/maven2/",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "rubygems",
    "upstreams": [
      {
        "name": "tuna",
        "url": "https://mirrors.tuna.tsinghua.edu.cn/rubygems/",
        "priority": 10
      },
      {
        "name": "rubygems",
        "url": "https://rubygems.org",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "composer",
    "upstreams": [
      {
        "name": "aliyun",
        "url": "https://mirrors.aliyun.com/composer/",
        "priority": 10
      },
      {
        "name": "packagist",
        "url": "https://repo.packagist.org",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "nuget",
    "upstreams": [
      {
        "name": "nuget",
        "url": "https://api.nuget.org",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "conda",
    "upstreams": [
      {
        "name": "tuna",
        "url": "https://mirrors.tuna.tsinghua.edu.cn/anaconda",
        "priority": 10
      },
      {
        "name": "official",
        "url": "https://repo.anaconda.com",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "cran",
    "upstreams": [
      {
        "name": "tuna",
        "url": "https://mirrors.tuna.tsinghua.edu.cn/CRAN",
        "priority": 10
      },
      {
        "name": "cloud-r",
        "url": "https://cloud.r-project.org",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "alpine",
    "upstreams": [
      {
        "name": "tuna",
        "url": "https://mirrors.tuna.tsinghua.edu.cn/alpine",
        "priority": 10
      },
      {
        "name": "official",
        "url": "https://dl-cdn.alpinelinux.org/alpine",
        "priority": 10,
        "official": true
      }
    ]
  },
  {
    "key": "helm",
    "upstreams": []
  },
  {
    "key": "huggingface",
    "upstreams": [
      {
        "name": "hf-mirror",
        "url": "https://hf-mirror.com",
        "priority": 10
      },
      {
        "name": "official",
        "url": "https://huggingface.co",
        "priority": 10,
        "forward_credentials": true,
        "official": true
      }
    ]
  }
] as const

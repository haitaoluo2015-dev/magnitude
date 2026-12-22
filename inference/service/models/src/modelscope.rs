//! ModelScope (魔搭) adapter: translates its native files, revisions, search and metadata APIs
//! into the shapes the rest of the model service already consumes. ModelScope also serves the
//! Hugging Face-style `/{repository}/resolve/{revision}/{path}` file URLs, so downloads and
//! header reads keep using the shared Hugging Face client once metadata and search come from here.

use futures_util::StreamExt;

use magnitude_service_contracts::inventory::InventoryError;

const MAX_MODELSCOPE_METADATA_BYTES: usize = 16 * 1024 * 1024;
const MODELSCOPE_SEARCH_CONCURRENCY: usize = 4;

pub(crate) fn is_modelscope_endpoint(endpoint: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(endpoint) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    host == "modelscope.cn"
        || host.ends_with(".modelscope.cn")
        || host == "modelscope.ai"
        || host.ends_with(".modelscope.ai")
}

#[derive(Debug, Clone)]
pub(crate) struct ModelScopeFile {
    pub(crate) path: String,
    pub(crate) size: u64,
    pub(crate) sha256: String,
}

#[derive(Debug, Clone)]
pub(crate) struct ModelScopeRevision {
    pub(crate) commit: String,
    pub(crate) files: Vec<ModelScopeFile>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ModelScopeDetail {
    pub(crate) last_modified: Option<String>,
    pub(crate) downloads: Option<u64>,
    pub(crate) likes: Option<u64>,
    pub(crate) gated: Option<serde_json::Value>,
    pub(crate) private: bool,
    pub(crate) tags: Vec<String>,
    pub(crate) license: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct ModelScopeRepository {
    pub(crate) repository: String,
    pub(crate) revision: ModelScopeRevision,
    pub(crate) detail: ModelScopeDetail,
}

#[derive(Debug, Clone)]
pub(crate) struct ModelScopeSearchItem {
    pub(crate) repository: String,
    pub(crate) revision: ModelScopeRevision,
    pub(crate) detail: ModelScopeDetail,
}

#[derive(Debug, Clone)]
pub(crate) struct ModelScopeSearchPage {
    pub(crate) items: Vec<ModelScopeSearchItem>,
    pub(crate) next_cursor: Option<String>,
}

#[derive(Debug, serde::Deserialize)]
struct Envelope<T> {
    #[serde(rename = "Success", default)]
    success: Option<bool>,
    #[serde(rename = "Code", default)]
    code: Option<u16>,
    #[serde(rename = "Data")]
    data: Option<T>,
}

#[derive(Debug, serde::Deserialize)]
struct OpenApiEnvelope<T> {
    #[serde(rename = "data")]
    data: Option<T>,
}

#[derive(Debug, serde::Deserialize)]
struct RevisionMapData {
    #[serde(rename = "RevisionMap", default)]
    revision_map: Option<RevisionMap>,
}

#[derive(Debug, Default, serde::Deserialize)]
struct RevisionMap {
    #[serde(rename = "Branches", default)]
    branches: Vec<RevisionEntry>,
    #[serde(rename = "Tags", default)]
    tags: Vec<RevisionEntry>,
}

#[derive(Debug, serde::Deserialize)]
struct RevisionEntry {
    #[serde(rename = "Revision", default)]
    revision: Option<String>,
    #[serde(rename = "Name", default)]
    name: Option<String>,
    #[serde(rename = "Tag", default)]
    tag: Option<String>,
    #[serde(rename = "Sha", default)]
    sha: Option<String>,
}

impl RevisionEntry {
    fn label(&self) -> Option<&str> {
        self.revision
            .as_deref()
            .or(self.name.as_deref())
            .or(self.tag.as_deref())
    }
}

#[derive(Debug, serde::Deserialize)]
struct FilesData {
    #[serde(rename = "Files", default)]
    files: Vec<FileEntry>,
}

#[derive(Debug, serde::Deserialize)]
struct FileEntry {
    #[serde(rename = "Path", default)]
    path: Option<String>,
    #[serde(rename = "Size", default)]
    size: Option<u64>,
    #[serde(rename = "Sha256", default)]
    sha256: Option<String>,
    #[serde(rename = "Type", default)]
    kind: Option<String>,
}

impl FileEntry {
    fn into_file(self) -> Option<ModelScopeFile> {
        if self
            .kind
            .as_deref()
            .is_some_and(|kind| !kind.eq_ignore_ascii_case("blob"))
        {
            return None;
        }
        let path = self.path?;
        let sha256 = self.sha256?.to_ascii_lowercase();
        if sha256.is_empty() {
            return None;
        }
        Some(ModelScopeFile {
            path,
            size: self.size.unwrap_or(0),
            sha256,
        })
    }
}

#[derive(Debug, Default, serde::Deserialize)]
struct Detail {
    #[serde(default, rename = "downloads")]
    downloads: Option<u64>,
    #[serde(default, rename = "likes")]
    likes: Option<u64>,
    #[serde(default, rename = "last_modified")]
    last_modified: Option<String>,
    #[serde(default, rename = "gated")]
    gated: Option<serde_json::Value>,
    #[serde(default, rename = "private")]
    private: Option<bool>,
    #[serde(default, rename = "tags")]
    tags: Vec<String>,
    #[serde(default, rename = "license")]
    license: Option<String>,
}

#[derive(Debug, serde::Deserialize)]
struct SearchData {
    #[serde(default)]
    models: Vec<SearchModel>,
}

#[derive(Debug, serde::Deserialize)]
struct SearchModel {
    id: String,
    #[serde(default)]
    downloads: Option<u64>,
    #[serde(default)]
    likes: Option<u64>,
    #[serde(default)]
    last_modified: Option<String>,
    #[serde(default)]
    gated: Option<serde_json::Value>,
    #[serde(default)]
    private: Option<bool>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    license: Option<String>,
}

impl SearchModel {
    fn into_detail(self) -> ModelScopeDetail {
        ModelScopeDetail {
            last_modified: self.last_modified,
            downloads: self.downloads,
            likes: self.likes,
            gated: normalize_gated(self.gated),
            private: self.private.unwrap_or(false),
            tags: self.tags,
            license: self.license,
        }
    }
}

impl Detail {
    fn into_scope(self) -> ModelScopeDetail {
        ModelScopeDetail {
            last_modified: self.last_modified,
            downloads: self.downloads,
            likes: self.likes,
            gated: normalize_gated(self.gated),
            private: self.private.unwrap_or(false),
            tags: self.tags,
            license: self.license,
        }
    }
}

fn normalize_gated(value: Option<serde_json::Value>) -> Option<serde_json::Value> {
    match value {
        Some(serde_json::Value::Bool(true)) => Some(serde_json::Value::Bool(true)),
        Some(serde_json::Value::String(reason)) if !reason.is_empty() && reason != "false" => {
            Some(serde_json::Value::String(reason))
        }
        _ => None,
    }
}

fn is_commit(value: &str) -> bool {
    (40..=64).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn repository_url(
    endpoint: &str,
    repository: &str,
    suffix: &[&str],
) -> Result<reqwest::Url, InventoryError> {
    let mut url = reqwest::Url::parse(endpoint.trim_end_matches('/'))
        .map_err(|error| InventoryError::Internal(error.to_string()))?;
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|()| InventoryError::Internal("invalid ModelScope endpoint".to_owned()))?;
        segments.pop_if_empty();
        for segment in ["api", "v1", "models"] {
            segments.push(segment);
        }
        for segment in repository.split('/').filter(|segment| !segment.is_empty()) {
            segments.push(segment);
        }
        for segment in suffix {
            segments.push(segment);
        }
    }
    Ok(url)
}

fn openapi_models_url(endpoint: &str) -> Result<reqwest::Url, InventoryError> {
    let mut url = reqwest::Url::parse(endpoint.trim_end_matches('/'))
        .map_err(|error| InventoryError::Internal(error.to_string()))?;
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|()| InventoryError::Internal("invalid ModelScope endpoint".to_owned()))?;
        segments.pop_if_empty();
        for segment in ["openapi", "v1", "models"] {
            segments.push(segment);
        }
    }
    Ok(url)
}

async fn get_json<T: serde::de::DeserializeOwned>(
    http: &reqwest::Client,
    url: reqwest::Url,
) -> Result<T, InventoryError> {
    let response = crate::preview::send_hub_request(|| http.get(url.clone())).await?;
    let status = response.status();
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(InventoryError::ModelOperation {
            code: "hugging_face_rate_limited".to_owned(),
            message: "ModelScope is limiting requests from this computer. Try again shortly."
                .to_owned(),
            retryable: true,
        });
    }
    if matches!(
        status,
        reqwest::StatusCode::UNAUTHORIZED
            | reqwest::StatusCode::FORBIDDEN
            | reqwest::StatusCode::NOT_FOUND
    ) {
        return Err(InventoryError::NotFound(url.to_string()));
    }
    if !status.is_success() {
        return Err(InventoryError::Upstream(format!(
            "ModelScope metadata returned HTTP {status}"
        )));
    }
    let bytes =
        crate::preview::bounded_response_bytes(response, MAX_MODELSCOPE_METADATA_BYTES).await?;
    serde_json::from_slice(&bytes).map_err(|error| {
        InventoryError::Upstream(format!("ModelScope returned invalid metadata: {error}"))
    })
}

fn envelope_succeeded(success: Option<bool>, code: Option<u16>) -> bool {
    success != Some(false) && code.is_none_or(|code| code == 200)
}

async fn resolve_commit(
    http: &reqwest::Client,
    endpoint: &str,
    repository: &str,
    revision: &str,
) -> Result<String, InventoryError> {
    let requested = revision.trim();
    if requested.is_empty() {
        return Err(InventoryError::InvalidRequest(
            "a ModelScope repository revision is required".to_owned(),
        ));
    }
    let url = repository_url(endpoint, repository, &["revisions"])?;
    let envelope: Envelope<RevisionMapData> = match get_json(http, url).await {
        Ok(envelope) => envelope,
        Err(InventoryError::NotFound(_)) => {
            return Err(InventoryError::NotFound(format!(
                "{repository}@{requested}"
            )));
        }
        Err(error) => return Err(error),
    };
    if !envelope_succeeded(envelope.success, envelope.code) {
        return Err(InventoryError::NotFound(format!(
            "{repository}@{requested}"
        )));
    }
    let alias = if requested.eq_ignore_ascii_case("main") {
        Some("master")
    } else if requested.eq_ignore_ascii_case("master") {
        Some("main")
    } else {
        None
    };
    if let Some(map) = envelope.data.and_then(|data| data.revision_map) {
        let entry = map.branches.iter().chain(map.tags.iter()).find(|entry| {
            entry.label().is_some_and(|label| {
                label.eq_ignore_ascii_case(requested)
                    || alias.is_some_and(|alias| label.eq_ignore_ascii_case(alias))
            })
        });
        if let Some(sha) = entry.and_then(|entry| entry.sha.as_deref()) {
            if is_commit(sha) {
                return Ok(sha.to_ascii_lowercase());
            }
        }
    }
    if is_commit(requested) {
        return Ok(requested.to_ascii_lowercase());
    }
    Err(InventoryError::NotFound(format!(
        "{repository}@{requested}"
    )))
}

pub(crate) async fn fetch_revision_files(
    http: &reqwest::Client,
    endpoint: &str,
    repository: &str,
    revision: &str,
) -> Result<ModelScopeRevision, InventoryError> {
    let commit = resolve_commit(http, endpoint, repository, revision).await?;
    let mut url = repository_url(endpoint, repository, &["repo", "files"])?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("Revision", &commit);
        pairs.append_pair("Recursive", "true");
    }
    let envelope: Envelope<FilesData> = match get_json(http, url).await {
        Ok(envelope) => envelope,
        Err(InventoryError::NotFound(_)) => {
            return Err(InventoryError::NotFound(format!(
                "{repository}@{revision}"
            )));
        }
        Err(error) => return Err(error),
    };
    if !envelope_succeeded(envelope.success, envelope.code) {
        return Err(InventoryError::NotFound(format!(
            "{repository}@{revision}"
        )));
    }
    let files = envelope
        .data
        .map(|data| data.files)
        .unwrap_or_default()
        .into_iter()
        .filter_map(FileEntry::into_file)
        .collect::<Vec<_>>();
    if files.is_empty() {
        return Err(InventoryError::NotFound(format!(
            "{repository}@{revision}"
        )));
    }
    Ok(ModelScopeRevision { commit, files })
}

fn openapi_repository_url(
    endpoint: &str,
    repository: &str,
) -> Result<reqwest::Url, InventoryError> {
    let mut url = reqwest::Url::parse(endpoint.trim_end_matches('/'))
        .map_err(|error| InventoryError::Internal(error.to_string()))?;
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|()| InventoryError::Internal("invalid ModelScope endpoint".to_owned()))?;
        segments.pop_if_empty();
        for segment in ["openapi", "v1", "models"] {
            segments.push(segment);
        }
        for segment in repository.split('/').filter(|segment| !segment.is_empty()) {
            segments.push(segment);
        }
    }
    Ok(url)
}

async fn fetch_detail(
    http: &reqwest::Client,
    endpoint: &str,
    repository: &str,
) -> Result<ModelScopeDetail, InventoryError> {
    let url = openapi_repository_url(endpoint, repository)?;
    let envelope: OpenApiEnvelope<Detail> = get_json(http, url).await?;
    Ok(envelope
        .data
        .map(Detail::into_scope)
        .unwrap_or_default())
}

pub(crate) async fn fetch_repository(
    http: &reqwest::Client,
    endpoint: &str,
    repository: &str,
    revision: &str,
) -> Result<ModelScopeRepository, InventoryError> {
    let revision = fetch_revision_files(http, endpoint, repository, revision).await?;
    let detail = fetch_detail(http, endpoint, repository)
        .await
        .unwrap_or_default();
    Ok(ModelScopeRepository {
        repository: repository.to_owned(),
        revision,
        detail,
    })
}

fn looks_like_gguf_search(id: &str, tags: &[String]) -> bool {
    id.to_ascii_lowercase().contains("gguf")
        || tags
            .iter()
            .any(|tag| tag.to_ascii_lowercase().contains("gguf"))
}

fn direct_repository(query: &str) -> Option<String> {
    let mut parts = query.split('/');
    let owner = parts.next()?;
    let name = parts.next()?;
    if parts.next().is_some() || owner.is_empty() || name.is_empty() {
        return None;
    }
    if owner.contains('@')
        || owner.contains(':')
        || name.contains('@')
        || name.contains(':')
        || name.chars().any(char::is_whitespace)
    {
        return None;
    }
    Some(format!("{owner}/{name}"))
}

pub(crate) async fn search(
    http: &reqwest::Client,
    endpoint: &str,
    query: &str,
    cursor: Option<&str>,
    limit: u32,
) -> Result<ModelScopeSearchPage, InventoryError> {
    let trimmed = query.trim();
    if !trimmed.chars().any(char::is_whitespace) {
        if let Some(repository) = direct_repository(trimmed) {
            if let Ok(revision) = fetch_revision_files(http, endpoint, &repository, "main").await {
                let detail = fetch_detail(http, endpoint, &repository)
                    .await
                    .unwrap_or_default();
                return Ok(ModelScopeSearchPage {
                    items: vec![ModelScopeSearchItem {
                        repository,
                        revision,
                        detail,
                    }],
                    next_cursor: None,
                });
            }
        }
    }
    let page = cursor
        .and_then(|cursor| cursor.parse::<u32>().ok())
        .filter(|page| *page >= 1)
        .unwrap_or(1);
    let page_size = limit.saturating_mul(3).clamp(1, 50);
    let mut url = openapi_models_url(endpoint)?;
    {
        let mut pairs = url.query_pairs_mut();
        if !trimmed.is_empty() {
            pairs.append_pair("search", trimmed);
        }
        pairs.append_pair("page_size", &page_size.to_string());
        pairs.append_pair("page_number", &page.to_string());
    }
    let envelope: OpenApiEnvelope<SearchData> = get_json(http, url).await?;
    let models = envelope.data.map(|data| data.models).unwrap_or_default();
    let returned = models.len();
    let candidates = models
        .into_iter()
        .filter(|model| looks_like_gguf_search(&model.id, &model.tags))
        .take(limit as usize);
    let items = futures_util::stream::iter(candidates.map(|model| async move {
        let revision = fetch_revision_files(http, endpoint, &model.id, "main")
            .await
            .ok()?;
        if !revision
            .files
            .iter()
            .any(|file| file.path.to_ascii_lowercase().ends_with(".gguf"))
        {
            return None;
        }
        Some(ModelScopeSearchItem {
            repository: model.id.clone(),
            revision,
            detail: model.into_detail(),
        })
    }))
    .buffered(MODELSCOPE_SEARCH_CONCURRENCY)
    .filter_map(|item| async move { item })
    .collect::<Vec<_>>()
    .await;
    let next_cursor =
        (returned > 0 && returned >= page_size as usize).then(|| (page + 1).to_string());
    Ok(ModelScopeSearchPage { items, next_cursor })
}

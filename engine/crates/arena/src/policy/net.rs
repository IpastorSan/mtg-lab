//! The trained network: read from JSON, run with a hand-rolled matrix multiply.
//!
//! Two small multilayer perceptrons and nothing else, so there is no ML crate
//! here and none is wanted — a forward pass is a few nested loops:
//!
//! ```text
//! h      = relu(W_s2 · relu(W_s1 · norm(state) + b_s1) + b_s2)        the state tower
//! score  = W_o3 · relu(W_o2 · relu(W_o1 · [h, norm(option)] + b_o1) + b_o2) + b_o3
//! ```
//!
//! `norm` subtracts the training set's mean and divides by its spread, both
//! stored in the file, so the Rust side never has to know how features were
//! scaled. The file format is `docs/engine-design.md` § Policy pilot; the
//! trainer that writes it is `training/src/mtg_policy/train.py`.
//!
//! # Rust idiom this module leans on: validate at the door
//!
//! [`Network::from_json`] checks every shape once — that each layer's input is
//! the last one's output, that the towers fit the feature layout this build
//! encodes — and after that the forward pass indexes slices without a single
//! `Result`. A file that does not fit is refused with the reason, never run.

use serde::Deserialize;
use thiserror::Error;

use crate::policy::features::{FEATURE_VERSION, OPTION_DIM, STATE_DIM};

/// What the `format` field of a weights file must say.
pub const FORMAT: &str = "mtg-lab-policy";

/// Why a weights file was refused.
#[derive(Debug, Error)]
pub enum WeightsError {
    /// It is not JSON, or not this shape of JSON.
    #[error("not a policy weights file: {0}")]
    Parse(#[from] serde_json::Error),
    /// It is a weights file for something else, or another feature layout.
    #[error("{0}")]
    Mismatch(String),
}

/// The JSON on disk, before it is checked.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WeightsFile {
    format: String,
    feature_version: u32,
    state_dim: usize,
    option_dim: usize,
    state_mean: Vec<f32>,
    state_std: Vec<f32>,
    option_mean: Vec<f32>,
    option_std: Vec<f32>,
    state_layers: Vec<LayerFile>,
    option_layers: Vec<LayerFile>,
}

/// One linear layer as written: `weight[out][in]` and `bias[out]`.
#[derive(Debug, Deserialize)]
struct LayerFile {
    weight: Vec<Vec<f32>>,
    bias: Vec<f32>,
}

/// One linear layer, flattened row-major for the multiply.
#[derive(Debug, Clone)]
struct Layer {
    inputs: usize,
    weight: Vec<f32>,
    bias: Vec<f32>,
}

impl Layer {
    /// Flatten one layer, checking it takes `inputs` numbers.
    fn of(file: LayerFile, inputs: usize, name: &str) -> Result<Self, WeightsError> {
        if file.weight.len() != file.bias.len() || file.weight.iter().any(|row| row.len() != inputs)
        {
            return Err(WeightsError::Mismatch(format!(
                "layer {name} is not {} × {inputs} with a bias of {}",
                file.bias.len(),
                file.bias.len()
            )));
        }
        Ok(Self { inputs, weight: file.weight.concat(), bias: file.bias })
    }

    /// How many numbers it produces.
    fn outputs(&self) -> usize {
        self.bias.len()
    }

    /// `out = W · input + b`, then `max(0, ·)` when `relu`.
    fn apply(&self, input: &[f32], out: &mut Vec<f32>, relu: bool) {
        out.clear();
        for (row, bias) in self.weight.chunks_exact(self.inputs).zip(&self.bias) {
            let sum = dot(row, input) + bias;
            out.push(if relu { sum.max(0.0) } else { sum });
        }
    }
}

/// A checked network, ready to score.
#[derive(Debug, Clone)]
pub struct Network {
    state_mean: Vec<f32>,
    state_scale: Vec<f32>,
    option_mean: Vec<f32>,
    option_scale: Vec<f32>,
    state_layers: Vec<Layer>,
    /// The option tower's first layer, which reads `[h, option]`; apart from
    /// the rest because its `h` half is multiplied once per question.
    option_first: Layer,
    option_rest: Vec<Layer>,
}

/// A question's state, run through the state tower and the `h` half of the
/// option tower's first layer: everything about a question that its options
/// share. [`Network::context`] makes one, [`Network::score`] reads it.
#[derive(Debug, Clone)]
pub struct Context(Vec<f32>);

impl Network {
    /// Read and check a weights file.
    ///
    /// # Errors
    ///
    /// [`WeightsError`] when the JSON is not a weights file, was trained on
    /// another feature layout, or has layers whose shapes do not chain.
    pub fn from_json(source: &str) -> Result<Self, WeightsError> {
        let file: WeightsFile = serde_json::from_str(source)?;
        let mismatch = |reason: String| Err(WeightsError::Mismatch(reason));
        if file.format != FORMAT {
            return mismatch(format!("format is `{}`, not `{FORMAT}`", file.format));
        }
        if (file.feature_version, file.state_dim, file.option_dim)
            != (FEATURE_VERSION, STATE_DIM, OPTION_DIM)
        {
            return mismatch(format!(
                "trained on feature layout v{} ({} state, {} option numbers); \
                 this build encodes v{FEATURE_VERSION} ({STATE_DIM}, {OPTION_DIM}) — retrain",
                file.feature_version, file.state_dim, file.option_dim
            ));
        }
        let norms = [
            (&file.state_mean, STATE_DIM),
            (&file.state_std, STATE_DIM),
            (&file.option_mean, OPTION_DIM),
            (&file.option_std, OPTION_DIM),
        ];
        if norms.iter().any(|(values, dim)| values.len() != *dim) {
            return mismatch("a normalisation vector has the wrong length".to_owned());
        }

        let (state_layers, width) = chain(file.state_layers, STATE_DIM, "state")?;
        let (mut option_layers, outputs) = chain(file.option_layers, width + OPTION_DIM, "option")?;
        if option_layers.is_empty() || outputs != 1 {
            return mismatch("the option tower must end in a single score".to_owned());
        }
        let option_first = option_layers.remove(0);

        Ok(Self {
            state_mean: file.state_mean,
            state_scale: file.state_std.iter().map(|it| 1.0 / it.max(1e-6)).collect(),
            option_mean: file.option_mean,
            option_scale: file.option_std.iter().map(|it| 1.0 / it.max(1e-6)).collect(),
            state_layers,
            option_first,
            option_rest: option_layers,
        })
    }

    /// Score every option of one question; higher is better.
    #[must_use]
    pub fn scores(&self, state: &[f32], options: &[Vec<f32>]) -> Vec<f32> {
        self.score(&self.context(state), options)
    }

    /// Run a question's state through everything its options share.
    ///
    /// The state tower, then the `h` half of the first option layer: the same
    /// for every option, so a question pays for it once — and a request that
    /// asks one question per attacker pays for it once per request.
    #[must_use]
    pub fn context(&self, state: &[f32]) -> Context {
        let (mut here, mut next) =
            (normalise(state, &self.state_mean, &self.state_scale), Vec::new());
        for layer in &self.state_layers {
            layer.apply(&here, &mut next, true);
            std::mem::swap(&mut here, &mut next);
        }
        let first = &self.option_first;
        let shared = first
            .weight
            .chunks_exact(first.inputs)
            .zip(&first.bias)
            .map(|(row, bias)| dot(&row[..here.len()], &here) + bias)
            .collect();
        Context(shared)
    }

    /// Score options against a context; higher is better.
    #[must_use]
    pub fn score(&self, context: &Context, options: &[Vec<f32>]) -> Vec<f32> {
        let first = &self.option_first;
        let width = first.inputs - OPTION_DIM;
        let last = self.option_rest.len();
        let mut next = Vec::new();
        options
            .iter()
            .map(|option| {
                let option = normalise(option, &self.option_mean, &self.option_scale);
                let mut here: Vec<f32> = first
                    .weight
                    .chunks_exact(first.inputs)
                    .zip(&context.0)
                    .map(|(row, base)| {
                        let sum = dot(&row[width..], &option) + base;
                        if last == 0 { sum } else { sum.max(0.0) }
                    })
                    .collect();
                for (index, layer) in self.option_rest.iter().enumerate() {
                    layer.apply(&here, &mut next, index + 1 != last);
                    std::mem::swap(&mut here, &mut next);
                }
                here[0]
            })
            .collect()
    }
}

/// Check and flatten one tower, starting from `inputs` numbers; hands back the
/// layers and how many numbers the last one produces.
fn chain(
    files: Vec<LayerFile>,
    mut inputs: usize,
    tower: &str,
) -> Result<(Vec<Layer>, usize), WeightsError> {
    let mut layers = Vec::with_capacity(files.len());
    for (index, file) in files.into_iter().enumerate() {
        let layer = Layer::of(file, inputs, &format!("{tower}.{index}"))?;
        inputs = layer.outputs();
        layers.push(layer);
    }
    Ok((layers, inputs))
}

/// The dot product of two equally long slices.
///
/// Eight running sums rather than one: float addition is not associative, so
/// the compiler may not reorder a single `.sum()` into SIMD lanes, but eight
/// independent sums *are* the lanes, and it vectorises them. Most of a policy
/// decision's time is this loop, and the eight lanes make it several times
/// faster without an `unsafe` intrinsic in sight.
fn dot(left: &[f32], right: &[f32]) -> f32 {
    let mut lanes = [0.0_f32; 8];
    let (left_chunks, right_chunks) = (left.chunks_exact(8), right.chunks_exact(8));
    let tail: f32 =
        left_chunks.remainder().iter().zip(right_chunks.remainder()).map(|(a, b)| a * b).sum();
    for (a, b) in left_chunks.zip(right_chunks) {
        for lane in 0..8 {
            lanes[lane] += a[lane] * b[lane];
        }
    }
    lanes.iter().sum::<f32>() + tail
}

/// `(value - mean) / std`, with `1 / std` precomputed.
fn normalise(values: &[f32], mean: &[f32], scale: &[f32]) -> Vec<f32> {
    values
        .iter()
        .zip(mean)
        .zip(scale)
        .map(|((value, mean), scale)| (value - mean) * scale)
        .collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::{FORMAT, Network};
    use crate::policy::features::{FEATURE_VERSION, OPTION_DIM, STATE_DIM};

    /// A network whose score is the sum of these option features, unscaled.
    ///
    /// The state tower is one layer of zeros; the option tower is one layer
    /// that reads a single input. Small enough to reason about by hand, which
    /// is what a test of the pilot wants from a network.
    pub(crate) fn picks_features(features: &[usize]) -> Network {
        let hidden = 2;
        let mut option_row = vec![0.0_f32; hidden + OPTION_DIM];
        for feature in features {
            option_row[hidden + feature] = 1.0;
        }
        let json = serde_json::json!({
            "format": FORMAT,
            "featureVersion": FEATURE_VERSION,
            "stateDim": STATE_DIM,
            "optionDim": OPTION_DIM,
            "stateMean": vec![0.0; STATE_DIM],
            "stateStd": vec![1.0; STATE_DIM],
            "optionMean": vec![0.0; OPTION_DIM],
            "optionStd": vec![1.0; OPTION_DIM],
            "stateLayers": [{ "weight": vec![vec![0.0; STATE_DIM]; hidden], "bias": vec![0.0; hidden] }],
            "optionLayers": [{ "weight": [option_row], "bias": [0.0] }],
        });
        Network::from_json(&json.to_string()).expect("a well-formed network loads")
    }

    #[test]
    fn a_network_scores_what_its_weights_say() {
        let network = picks_features(&[3]);
        let mut low = vec![0.0; OPTION_DIM];
        let mut high = vec![0.0; OPTION_DIM];
        low[3] = 1.0;
        high[3] = 5.0;
        let scores = network.scores(&vec![0.0; STATE_DIM], &[low, high]);
        assert_eq!(scores, [1.0, 5.0]);
    }

    #[test]
    fn a_file_for_another_layout_is_refused_with_the_reason() {
        let json = serde_json::json!({
            "format": FORMAT,
            "featureVersion": FEATURE_VERSION + 1,
            "stateDim": STATE_DIM,
            "optionDim": OPTION_DIM,
            "stateMean": [], "stateStd": [], "optionMean": [], "optionStd": [],
            "stateLayers": [], "optionLayers": [],
        });
        let refused = Network::from_json(&json.to_string()).expect_err("another layout");
        assert!(refused.to_string().contains("retrain"), "{refused}");
    }
}
